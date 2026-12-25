// Serves the Hagemi WebGL renderer to a transparent standalone Electron window over loopback HTTP + SSE.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { companionDataDir } from '../../../lib/paths.mjs';
import { readArt, rendererSource } from './renderer-source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STANDALONE_MAIN = join(HERE, '..', 'standalone', 'main.cjs');
const MAX_BODY_BYTES = 64 * 1024;
const RESTART_WINDOW_MS = 2 * 60 * 1000;
const MAX_RESTARTS = 5;
const RESTART_DELAY_MS = 5000;

export function resolveDisplayMode(env = process.env) {
  const raw = String(env?.HAGEMI_DISPLAY_MODE || '').trim().toLowerCase();
  if (raw === 'cdp' || raw === 'standalone' || raw === 'auto') {
    return { mode: raw, explicit: true };
  }
  return { mode: 'standalone', explicit: false };
}

export function resolveElectronBinary({
  env = process.env,
  home = homedir(),
  dataDir = companionDataDir({ env, home }),
  platform = process.platform,
  exists = existsSync,
} = {}) {
  const override = typeof env.HAGEMI_ELECTRON_BIN === 'string' ? env.HAGEMI_ELECTRON_BIN.trim() : '';
  const candidates = [];
  if (override !== '') candidates.push(override);

  if (platform === 'darwin') {
    candidates.push(
      join(dataDir, 'electron', 'Electron.app', 'Contents', 'MacOS', 'Electron'),
      join(home, '.dsh', 'electron', 'Electron.app', 'Contents', 'MacOS', 'Electron'),
      '/Applications/Electron.app/Contents/MacOS/Electron',
    );
  } else if (platform === 'win32') {
    candidates.push(join(dataDir, 'electron', 'electron.exe'));
  } else {
    candidates.push(join(dataDir, 'electron', 'electron'));
  }

  for (const bin of candidates) {
    try {
      if (bin && exists(bin)) return bin;
    } catch {
      /* Ignore unreadable candidate path. */
    }
  }
  return null;
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('payload-too-large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid-json'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function buildStandaloneHtml(token) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Hagemi Pet</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
  }
</style>
</head>
<body>
<script>
(() => {
  const TOKEN = ${JSON.stringify(token)};
  const SESSION_ID = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
  const queue = [];
  const outbound = [];
  let sseOpen = false;

  function deliver(msg) {
    if (window.__hagemiPet) {
      window.__hagemiPet.receive(msg);
    } else {
      queue.push(msg);
      if (queue.length > 64) queue.shift();
    }
  }

  function flushQueue() {
    if (!window.__hagemiPet || queue.length === 0) return;
    for (const msg of queue.splice(0)) window.__hagemiPet.receive(msg);
  }

  function postMessage(msg) {
    fetch('/msg?token=' + encodeURIComponent(TOKEN) + '&sessionId=' + encodeURIComponent(SESSION_ID), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...msg, sessionId: SESSION_ID }),
    }).catch(() => {});
  }

  const flushTimer = setInterval(() => {
    if (window.__hagemiPet) {
      flushQueue();
      clearInterval(flushTimer);
    }
  }, 30);

  window.__hagemiCall = json => {
    let msg;
    try { msg = JSON.parse(json); } catch { return; }
    if (msg.type === 'art') {
      fetch('/art?name=' + encodeURIComponent(msg.name) + '&token=' + encodeURIComponent(TOKEN))
        .then(res => (res.ok ? res.text() : ''))
        .then(data => deliver({ t: 'art', name: msg.name, data: data || null }))
        .catch(() => deliver({ t: 'art', name: msg.name, data: null }));
      return;
    }
    if (msg.type === 'ready') flushQueue();
    if (!sseOpen) {
      outbound.push(msg);
      if (outbound.length > 64) outbound.shift();
      return;
    }
    postMessage(msg);
  };

  const events = new EventSource('/events?token=' + encodeURIComponent(TOKEN) + '&sessionId=' + encodeURIComponent(SESSION_ID));
  events.onopen = () => {
    sseOpen = true;
    for (const msg of outbound.splice(0)) postMessage(msg);
  };
  events.onmessage = event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.t === 'remount') {
      location.reload();
      return;
    }
    deliver(msg);
  };
})();
</script>
<script src="/pet.js?token=${encodeURIComponent(token)}"></script>
</body>
</html>`;
}

export class StandaloneBridge {
  constructor({
    onMessage = () => {},
    log = () => {},
    dataDir = companionDataDir(),
    spawnFn = spawn,
    resolveBinary = resolveElectronBinary,
  } = {}) {
    this.onMessage = onMessage;
    this.log = log;
    this.dataDir = dataDir;
    this.spawnFn = spawnFn;
    this.resolveBinary = resolveBinary;

    this.sessions = new Map();
    this.token = randomBytes(32).toString('hex');
    this.server = null;
    this.port = 0;
    this.pageUrl = '';
    this.child = null;
    this.stopped = false;
    this.started = false;
    this.starting = null;
    this.restartTimer = null;
    this.restartTimes = [];
    this.health = { mode: 'standalone', state: 'waiting', windows: 0 };
  }

  updateHealth(extra = {}) {
    this.health = {
      mode: 'standalone',
      state: this.sessions.size > 0 ? 'mounted' : 'waiting',
      windows: this.sessions.size,
      ...extra,
    };
  }

  isAuthorized(req, url) {
    const queryToken = url.searchParams.get('token');
    if (queryToken && tokensEqual(queryToken, this.token)) return true;
    const header = req.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return tokensEqual(header.slice(7).trim(), this.token);
    }
    return false;
  }

  async ensureServer() {
    if (this.server) return this.port;
    const html = buildStandaloneHtml(this.token);
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (!this.isAuthorized(req, url)) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(html);
          return;
        }

        if (req.method === 'GET' && url.pathname === '/pet.js') {
          const { source } = rendererSource({ standalone: true });
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(source);
          return;
        }

        if (req.method === 'GET' && url.pathname === '/art') {
          const data = readArt(url.searchParams.get('name'));
          res.writeHead(data ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(data || '');
          return;
        }

        if (req.method === 'GET' && url.pathname === '/events') {
          const sessionId = url.searchParams.get('sessionId') || randomUUID();
          const prev = this.sessions.get(sessionId);
          if (prev) this.closeSession(prev);

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(': ok\n\n');

          const keepalive = setInterval(() => {
            if (!res.writableEnded) res.write(': ping\n\n');
          }, 25000);
          keepalive.unref?.();

          const session = { id: sessionId, res, ready: false, closed: false, keepalive };
          this.sessions.set(sessionId, session);
          this.updateHealth();

          const cleanup = () => this.closeSession(session);
          req.on('close', cleanup);
          res.on('close', cleanup);
          return;
        }

        if (req.method === 'POST' && url.pathname === '/msg') {
          const body = await readJsonBody(req);
          const sessionId = body?.sessionId || url.searchParams.get('sessionId') || '';
          const session = (sessionId && this.sessions.get(sessionId))
            || this.sessions.values().next().value
            || null;
          if (session && body?.type === 'ready') session.ready = true;
          if (session && body && typeof body.type === 'string') {
            this.onMessage(body, session);
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
      } catch (error) {
        const code = Number(error?.statusCode) || 500;
        if (!res.headersSent) {
          res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        }
        res.end(JSON.stringify({ ok: false, error: error?.message || 'internal-error' }));
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const address = server.address();
    this.server = server;
    this.port = typeof address === 'object' && address ? address.port : 0;
    this.pageUrl = `http://127.0.0.1:${this.port}/?token=${encodeURIComponent(this.token)}`;
    return this.port;
  }

  closeSession(session) {
    if (!session || session.closed) return;
    session.closed = true;
    clearInterval(session.keepalive);
    if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
    try {
      if (!session.res.writableEnded) session.res.end();
    } catch {
      /* Stream already closed. */
    }
    this.updateHealth();
  }

  post(session, message) {
    if (!session || session.closed || session.res.writableEnded) return;
    try {
      session.res.write(`data: ${JSON.stringify(message)}\n\n`);
    } catch {
      this.closeSession(session);
    }
  }

  broadcast(message) {
    for (const session of this.sessions.values()) {
      if (session.ready) this.post(session, message);
    }
  }

  remount(session) {
    this.post(session, { t: 'remount' });
  }

  spawnElectron(bin) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const args = ['--no-sandbox'];
    if (env.HAGEMI_SOFTWARE_GPU === '1') args.push('--disable-gpu');
    // Use --flag=value form so Chromium/Electron on Windows does not treat trailing paths as positional args.
    args.push(
      STANDALONE_MAIN,
      `--url=${this.pageUrl}`,
      `--data-dir=${this.dataDir}`,
      `--parent-pid=${process.pid}`,
    );

    const proc = this.spawnFn(bin, args, {
      cwd: dirname(STANDALONE_MAIN),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = proc;

    proc.stdout?.on('data', chunk => {
      const text = String(chunk).trim();
      if (text && process.env.HAGEMI_DEBUG) this.log(`standalone: ${text}`);
    });
    proc.stderr?.on('data', chunk => {
      const text = String(chunk).trim();
      if (text && process.env.HAGEMI_DEBUG) this.log(`standalone: ${text}`);
    });
    proc.on('exit', code => {
      if (this.child === proc) this.child = null;
      if (this.stopped || !this.started) return;
      this.log(`standalone exited (${code ?? 'signal'})`);
      const now = Date.now();
      this.restartTimes = this.restartTimes.filter(ts => now - ts < RESTART_WINDOW_MS);
      if (this.restartTimes.length >= MAX_RESTARTS) {
        this.updateHealth({ state: 'failed', message: 'electron-restart-limit' });
        return;
      }
      this.restartTimes.push(now);
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.stopped || !this.started) return;
        const nextBin = this.resolveBinary({ dataDir: this.dataDir });
        if (nextBin) this.spawnElectron(nextBin);
      }, RESTART_DELAY_MS);
      this.restartTimer.unref?.();
    });

    this.log(`standalone window launched (pid ${proc.pid ?? 'unknown'})`);
    return proc;
  }

  async start() {
    if (this.starting) return this.starting;
    if (this.started && this.child && this.child.exitCode === null && !this.child.killed) {
      return { ok: true, already: true, port: this.port };
    }
    this.stopped = false;
    this.starting = (async () => {
      const bin = this.resolveBinary({ dataDir: this.dataDir });
      if (!bin) {
        this.updateHealth({ state: 'unavailable', message: 'electron-binary-not-found' });
        this.log('standalone unavailable: electron-binary-not-found');
        return { ok: false, error: 'electron-missing' };
      }
      await this.ensureServer();
      this.started = true;
      this.updateHealth();
      this.spawnElectron(bin);
      return { ok: true, port: this.port, bin };
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async stop() {
    this.stopped = true;
    this.started = false;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;

    for (const session of [...this.sessions.values()]) this.closeSession(session);

    const proc = this.child;
    this.child = null;
    if (proc) {
      try { proc.stdin?.end(); } catch {}
      try { proc.kill(); } catch {}
    }

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise(resolve => srv.close(() => resolve()));
    }
    this.updateHealth({ state: 'stopped', windows: 0 });
  }
}
