import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readIpcInfo } from '../lib/ipc-client.mjs';
import { createMcpHandler } from '../mcp/handlers.mjs';
import { startIpcServer } from '../sidecars/pet/lib/ipc-server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-mcp-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function rawHttp({ port, path, method = 'GET', token }) {
  return new Promise((resolve, reject) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('MCP handler supports initialize, tool discovery, memory/prefs tools, and authenticated Sidecar IPC', async t => {
  const dataDir = tempDir(t);
  const moodEvents = [];
  const sayEvents = [];
  const server = await startIpcServer({
    dataDir,
    getStatus: () => ({ state: 'idle', facts: { running: 1, subagents: 0 }, quota: { level: 0.85, mood: 'ok' } }),
    onMood: event => moodEvents.push(event),
    onSay: event => sayEvents.push(event),
  });
  let stopped = false;
  t.after(async () => { if (!stopped) await server.stop(); });

  const info = readIpcInfo(dataDir);
  assert.equal(info.port, server.port);
  const unauth = await rawHttp({ port: server.port, path: '/status' });
  assert.equal(unauth.status, 401);
  const wrongAuth = await rawHttp({ port: server.port, path: '/status', token: 'wrong-token' });
  assert.equal(wrongAuth.status, 401);

  const handle = createMcpHandler({ dataDir });
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.serverInfo.name, 'hagemi-pet');
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await handle({ jsonrpc: '2.0', id: 2, method: 'ping' })).result, {});

  const listed = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const names = listed.result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['hagemi_status', 'hagemi_remember', 'hagemi_recall', 'hagemi_prefs', 'hagemi_mood', 'hagemi_say']);

  const remembered = await handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'hagemi_remember',
      arguments: { kind: 'pitfall', project: 'gemimi', text: '更新器需要 realpathSync', ref: 'sidecars/pet/lib/updater.mjs' },
    },
  });
  assert.equal(remembered.result.structuredContent.added, true);

  const recalled = await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'hagemi_recall', arguments: { query: 'realpathSync', project: 'gemimi' } },
  });
  assert.equal(recalled.result.structuredContent.count, 1);

  const prefsSet = await handle({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'hagemi_prefs', arguments: { key: 'hagemi:mood', value: '极其开心' } },
  });
  assert.equal(prefsSet.result.structuredContent.value, '极其开心');

  const statusOnline = await handle({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'hagemi_status', arguments: {} },
  });
  assert.equal(statusOnline.result.structuredContent.ipcOnline, true);
  assert.equal(statusOnline.result.structuredContent.sidecar.quota.level, 0.85);

  const moodRes = await handle({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: {
      name: 'hagemi_mood',
      arguments: { mood: 'smug', gesture: 'spin', burst: 'confetti', seconds: 20, label: '极其得意' },
    },
  });
  assert.equal(moodRes.result.structuredContent.ipcOnline, true);
  assert.equal(moodEvents.length, 1);
  assert.deepEqual(moodEvents[0], { state: 'proud', ms: 20000, gesture: 'spin', burst: 'confetti', label: '极其得意' });

  const sayRes = await handle({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'hagemi_say', arguments: { text: '搞定啦 — 极其开心!', mood: 'happy' } },
  });
  assert.equal(sayRes.result.structuredContent.ipcOnline, true);
  assert.equal(sayEvents.length, 1);
  assert.equal(sayEvents[0].text, '搞定啦，极其开心！');
  assert.equal(sayEvents[0].mood, 'happy');

  const clearRes = await handle({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'hagemi_mood', arguments: { action: 'clear' } },
  });
  assert.equal(clearRes.result.structuredContent.ipcOnline, true);
  assert.equal(moodEvents[1].clear, true);

  const listRes = await handle({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'hagemi_mood', arguments: { action: 'list' } },
  });
  assert.ok(listRes.result.structuredContent.moods.includes('smug'));

  await server.stop();
  stopped = true;
  assert.equal(readIpcInfo(dataDir), null);

  const offlineMood = await handle({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'hagemi_mood', arguments: { mood: 'love' } },
  });
  assert.equal(offlineMood.result.isError, undefined);
  assert.equal(offlineMood.result.structuredContent.ipcOnline, false);
});

test('MCP stdio server processes newline-delimited JSON-RPC over stdin/stdout cleanly', async t => {
  const dataDir = tempDir(t);
  const child = spawn(process.execPath, [join(ROOT, 'mcp', 'server.mjs')], {
    env: { ...process.env, HAGEMI_DATA_DIR: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill(); } catch {} });

  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const rl = createInterface({ input: child.stdout });
  const lines = [];
  const waiters = [];
  const waitLine = () => new Promise((resolve, reject) => {
    if (lines.length > 0) return resolve(lines.shift());
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(onLine);
      if (idx >= 0) waiters.splice(idx, 1);
      reject(new Error('MCP server response timeout'));
    }, 5000);
    function onLine(line) {
      clearTimeout(timer);
      resolve(line);
    }
    waiters.push(onLine);
  });
  rl.on('line', line => {
    if (!line.trim()) return;
    if (waiters.length > 0) waiters.shift()(line);
    else lines.push(line);
  });

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  const initResp = JSON.parse(await waitLine());
  assert.equal(initResp.id, 1);
  assert.equal(initResp.result.serverInfo.name, 'hagemi-pet');

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hagemi_remember', arguments: { kind: 'user', text: '测试 stdio 记住偏好' } } })}\n`);
  const remResp = JSON.parse(await waitLine());
  assert.equal(remResp.id, 2);
  assert.equal(remResp.result.structuredContent.added, true);

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hagemi_recall', arguments: { query: 'stdio 偏好' } } })}\n`);
  const recResp = JSON.parse(await waitLine());
  assert.equal(recResp.id, 3);
  assert.equal(recResp.result.structuredContent.count, 1);

  child.stdin.end();
  await new Promise(resolve => child.once('exit', resolve));
  assert.equal(stderr, '');
});
