import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { get as httpGet, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMcpHandler } from '../mcp/handlers.mjs';
import { resolveDisplayMode, resolveElectronBinary, StandaloneBridge } from '../sidecars/pet/lib/standalone-bridge.mjs';

const require = createRequire(import.meta.url);
const {
  DEFAULT_PET_SIZE,
  baseWindowSize,
  clampPetToArea,
  clampPetToUnion,
  computeWindowLayout,
  defaultPetPosition,
  displayUnion,
  hitRectFromWindow,
  marginFor,
  petFromWindow,
} = require('../sidecars/pet/standalone/layout.cjs');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-standalone-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function httpCall({ port, path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (body !== null) reqHeaders['Content-Length'] = Buffer.byteLength(body);
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers: reqHeaders }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('resolveDisplayMode defaults to standalone and honors explicit HAGEMI_DISPLAY_MODE overrides', () => {
  assert.deepEqual(resolveDisplayMode({}), { mode: 'standalone', explicit: false });
  assert.deepEqual(resolveDisplayMode({ HAGEMI_DISPLAY_MODE: 'cdp' }), { mode: 'cdp', explicit: true });
  assert.deepEqual(resolveDisplayMode({ HAGEMI_DISPLAY_MODE: 'standalone' }), { mode: 'standalone', explicit: true });
  assert.deepEqual(resolveDisplayMode({ HAGEMI_DISPLAY_MODE: 'auto' }), { mode: 'auto', explicit: true });
  assert.deepEqual(resolveDisplayMode({ HAGEMI_DISPLAY_MODE: 'invalid' }), { mode: 'standalone', explicit: false });
});

test('resolveElectronBinary prefers override, then companion dir, then .dsh fallback on darwin', () => {
  const dataDir = '/tmp/hagemi-data';
  const home = '/Users/demo';
  const companionBin = join(dataDir, 'electron', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  const dshBin = join(home, '.dsh', 'electron', 'Electron.app', 'Contents', 'MacOS', 'Electron');

  assert.equal(
    resolveElectronBinary({
      env: { HAGEMI_ELECTRON_BIN: '/custom/Electron' },
      home,
      dataDir,
      platform: 'darwin',
      exists: p => p === '/custom/Electron' || p === companionBin,
    }),
    '/custom/Electron',
  );

  assert.equal(
    resolveElectronBinary({
      env: {},
      home,
      dataDir,
      platform: 'darwin',
      exists: p => p === companionBin || p === dshBin,
    }),
    companionBin,
  );

  assert.equal(
    resolveElectronBinary({
      env: {},
      home,
      dataDir,
      platform: 'darwin',
      exists: p => p === dshBin,
    }),
    dshBin,
  );

  assert.equal(
    resolveElectronBinary({
      env: {},
      home,
      dataDir,
      platform: 'darwin',
      exists: () => false,
    }),
    null,
  );
});

test('StandaloneBridge serves authenticated HTML, renderer, art, SSE stream, and strips ELECTRON_RUN_AS_NODE', async t => {
  const dataDir = tempDir(t);
  const received = [];
  const spawns = [];

  const prevRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  t.after(() => {
    if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode;
  });

  let endedStdin = false;
  let killed = false;
  const fakeSpawn = (bin, args, opts) => {
    spawns.push({ bin, args, opts });
    const child = new EventEmitter();
    child.pid = 4242;
    child.exitCode = null;
    child.killed = false;
    child.stdin = { end() { endedStdin = true; } };
    child.stdout = null;
    child.stderr = null;
    child.kill = () => { killed = true; child.killed = true; };
    return child;
  };

  const bridge = new StandaloneBridge({
    dataDir,
    onMessage: (msg, session) => received.push({ msg, sessionId: session.id }),
    spawnFn: fakeSpawn,
    resolveBinary: () => '/fake/Electron',
  });
  t.after(() => bridge.stop());

  const started = await bridge.start();
  assert.equal(started.ok, true);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].bin, '/fake/Electron');
  assert.equal(spawns[0].opts.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.ok(spawns[0].args.includes('--no-sandbox'));
  assert.ok(spawns[0].args.some(arg => arg.startsWith('--url=')));
  assert.ok(spawns[0].args.some(arg => arg.startsWith('--data-dir=')));
  assert.ok(spawns[0].args.some(arg => arg.startsWith('--parent-pid=')));

  const unauthPaths = ['/', '/pet.js', '/art?name=idle', '/events'];
  for (const p of unauthPaths) {
    const res = await httpCall({ port: bridge.port, path: p });
    assert.equal(res.status, 401, p);
  }
  const unauthMsg = await httpCall({ port: bridge.port, path: '/msg', method: 'POST', body: '{}' });
  assert.equal(unauthMsg.status, 401);

  const authHeaders = { Authorization: `Bearer ${bridge.token}` };
  const html = await httpCall({ port: bridge.port, path: '/', headers: authHeaders });
  assert.equal(html.status, 200);
  assert.match(html.text, /background:\s*transparent/);

  const js = await httpCall({ port: bridge.port, path: '/pet.js', headers: authHeaders });
  assert.equal(js.status, 200);
  assert.match(js.text, /standalone:\s*true/);

  const artOk = await httpCall({ port: bridge.port, path: '/art?name=idle', headers: authHeaders });
  assert.equal(artOk.status, 200);
  assert.ok(artOk.text.length > 100);

  const artBad = await httpCall({ port: bridge.port, path: '/art?name=../secret', headers: authHeaders });
  assert.equal(artBad.status, 404);

  const sseMessages = [];
  const sseReq = await new Promise((resolve, reject) => {
    const req = httpGet(
      { hostname: '127.0.0.1', port: bridge.port, path: `/events?sessionId=win-1&token=${bridge.token}` },
      res => {
        res.setEncoding('utf8');
        res.on('data', chunk => sseMessages.push(chunk));
        resolve({ req, res });
      },
    );
    req.on('error', reject);
  });
  t.after(() => sseReq.req.destroy());

  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(bridge.health.state, 'mounted');
  assert.equal(bridge.health.windows, 1);

  const readyPost = await httpCall({
    port: bridge.port,
    path: `/msg?token=${bridge.token}`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'ready', sessionId: 'win-1' }),
  });
  assert.equal(readyPost.status, 200);
  assert.equal(received.length, 1);
  assert.equal(received[0].msg.type, 'ready');
  assert.equal(received[0].sessionId, 'win-1');

  bridge.broadcast({ t: 'say', text: '喵' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(sseMessages.join(''), /data: \{"t":"say","text":"喵"\}/);

  await bridge.stop();
  assert.equal(endedStdin, true);
  assert.equal(killed, true);
  assert.equal(bridge.health.state, 'stopped');
});

test('hagemi_status includes renderer mode and window count when sidecar renderer is present', async t => {
  const dataDir = tempDir(t);
  const handle = createMcpHandler({
    dataDir,
    callIpc: async () => ({
      ok: true,
      data: {
        state: 'idle',
        renderer: { mode: 'standalone', state: 'mounted', windows: 1 },
      },
    }),
  });

  const res = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hagemi_status', arguments: {} } });
  const text = res.result.content[0].text;
  assert.match(text, /窗口：standalone（mounted · 1 窗）/);
});

test('standalone layout uses 180px pet and 288x288 base window matching whale-musume', () => {
  assert.equal(DEFAULT_PET_SIZE, 180);
  assert.equal(marginFor(180), 54);
  assert.equal(baseWindowSize(180), 288);

  const area = { x: 0, y: 25, width: 1440, height: 875 };
  const def = defaultPetPosition(area, DEFAULT_PET_SIZE);
  assert.deepEqual(def, {
    x: Math.round(1440 - 180 - 54 - 24),
    y: Math.round(25 + 875 - 180 - 54 - 24),
  });
});

test('displayUnion and clampPetToUnion allow smooth cross-monitor dragging including negative coords', () => {
  const displays = [
    { workArea: { x: -1920, y: -120, width: 1920, height: 1055 } },
    { workArea: { x: 0, y: 25, width: 1440, height: 875 } },
  ];
  const union = displayUnion(displays);
  assert.deepEqual(union, { left: -1920, top: -120, right: 1440, bottom: 935 });

  // Crossing boundary seamlessly between primary x=0 and secondary x<0
  assert.deepEqual(clampPetToUnion(-90, 200, 180, union), { x: -90, y: 200 });
  assert.deepEqual(clampPetToUnion(-2100, -300, 180, union), { x: -1920, y: -120 });
  assert.deepEqual(clampPetToUnion(2000, 999, 180, union), { x: 1440 - 180, y: 935 - 180 });

  // Narrow fallback union still behaves cleanly
  const narrow = displayUnion([{ workArea: { x: 10, y: 20, width: 100, height: 100 } }]);
  assert.deepEqual(clampPetToUnion(50, 60, 180, narrow), { x: 10, y: 20 });

  // Snap to destination monitor workArea on drag end
  const secondaryArea = displays[0].workArea;
  assert.deepEqual(clampPetToArea(-1800, 820, 180, secondaryArea), { x: -1800, y: -120 + 1055 - 180 });
});

test('computeWindowLayout keeps pet screen coordinates invariant across idle, bubble, hud, and overlays', () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 };

  // Idle compact 288x288 window
  const midPet = { x: 600, y: 400 };
  const idle = computeWindowLayout({ pet: midPet, petSize: 180, area });
  assert.equal(idle.width, 288);
  assert.equal(idle.height, 288);
  assert.equal(idle.x + idle.left, midPet.x);
  assert.equal(idle.y + idle.top, midPet.y);
  assert.deepEqual(petFromWindow(idle, idle), midPet);

  // Bubble above pet
  const bubbleTop = computeWindowLayout({ pet: midPet, petSize: 180, area, bubble: true });
  assert.equal(bubbleTop.x + bubbleTop.left, midPet.x);
  assert.equal(bubbleTop.y + bubbleTop.top, midPet.y);
  assert.ok(bubbleTop.top >= 180);

  // Bubble near top monitor edge expands horizontally instead
  const topEdgePet = { x: 1200, y: 50 };
  const bubbleSide = computeWindowLayout({ pet: topEdgePet, petSize: 180, area, bubble: true });
  assert.equal(bubbleSide.x + bubbleSide.left, topEdgePet.x);
  assert.equal(bubbleSide.y + bubbleSide.top, topEdgePet.y);
  assert.ok(bubbleSide.left >= 272);

  // HUD near bottom edge vs normal position
  const hudMid = computeWindowLayout({ pet: midPet, petSize: 180, area, hud: true });
  assert.equal(hudMid.x + hudMid.left, midPet.x);
  assert.equal(hudMid.y + hudMid.top, midPet.y);
  assert.ok(hudMid.height >= 180 + 54 + 125);

  const bottomEdgePet = { x: 600, y: 710 };
  const hudTightBottom = computeWindowLayout({ pet: bottomEdgePet, petSize: 180, area, hud: true });
  assert.equal(hudTightBottom.x + hudTightBottom.left, bottomEdgePet.x);
  assert.equal(hudTightBottom.y + hudTightBottom.top, bottomEdgePet.y);
  assert.ok(hudTightBottom.top >= 125);

  // Overlay auto-flips side depending on available room on monitor
  const rightSidePet = { x: 1200, y: 400 };
  const panelLeft = computeWindowLayout({ pet: rightSidePet, petSize: 180, area, overlay: { width: 320, height: 640 } });
  assert.equal(panelLeft.overlaySide, 'left');
  assert.equal(panelLeft.x + panelLeft.left, rightSidePet.x);
  assert.equal(panelLeft.y + panelLeft.top, rightSidePet.y);
  assert.ok(panelLeft.left >= 336);
  assert.ok(panelLeft.height >= 656);

  const leftSidePet = { x: 40, y: 400 };
  const panelRight = computeWindowLayout({ pet: leftSidePet, petSize: 180, area, overlay: { width: 320, height: 640 } });
  assert.equal(panelRight.overlaySide, 'right');
  assert.equal(panelRight.x + panelRight.left, leftSidePet.x);
  assert.equal(panelRight.y + panelRight.top, leftSidePet.y);
  assert.ok(panelRight.width >= 180 + 54 + 336);

  // Hit rect stays centered identically on the pet in screen coordinates across layouts
  const hitIdle = hitRectFromWindow(idle, idle);
  const hitBubble = hitRectFromWindow(bubbleTop, bubbleTop);
  assert.deepEqual(hitBubble, hitIdle);
  assert.equal(hitIdle.right - hitIdle.left, Math.round(180 * 0.86));
  assert.equal(hitIdle.bottom - hitIdle.top, Math.round(180 * 0.96));
});
