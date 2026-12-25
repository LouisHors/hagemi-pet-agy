// Loopback HTTP IPC server inside the pet sidecar (127.0.0.1 ephemeral port + Bearer token).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { ipcFile } from '../../../lib/paths.mjs';
import {
  normalizeBurst,
  normalizeGesture,
  normalizeMoodName,
  resolvePetState,
  sanitizeBubbleText,
} from '../../../lib/pet-vocab.mjs';

const MAX_BODY_BYTES = 32 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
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

function authorized(req, expectedToken) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7).trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
}

export async function startIpcServer({
  dataDir,
  getStatus = () => ({}),
  onMood = () => {},
  onSay = () => {},
  log = () => {},
} = {}) {
  const token = randomBytes(32).toString('hex');
  const file = ipcFile(dataDir);

  const server = createServer(async (req, res) => {
    try {
      if (!authorized(req, token)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/status') {
        const status = await getStatus();
        sendJson(res, 200, { ok: true, ...status });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/mood') {
        const body = await readJsonBody(req);
        if (body?.clear === true) {
          await onMood({ clear: true });
          sendJson(res, 200, { ok: true, cleared: true });
          return;
        }
        const state = resolvePetState(body);
        if (state === '') {
          sendJson(res, 400, { ok: false, error: 'invalid-mood-or-state' });
          return;
        }
        const gesture = normalizeGesture(body?.gesture);
        if (gesture === null) {
          sendJson(res, 400, { ok: false, error: 'invalid-gesture' });
          return;
        }
        const burst = normalizeBurst(body?.burst);
        if (burst === null) {
          sendJson(res, 400, { ok: false, error: 'invalid-burst' });
          return;
        }
        const rawMs = body?.ms ?? (Number(body?.seconds) > 0 ? Number(body.seconds) * 1000 : 12000);
        const parsedMs = Number(rawMs);
        const ms = Number.isFinite(parsedMs) ? Math.min(600000, Math.max(100, Math.round(parsedMs))) : 12000;
        const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 40) : '';
        await onMood({ state, ms, gesture, burst, label });
        sendJson(res, 200, { ok: true, state, ms, gesture, burst });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/say') {
        const body = await readJsonBody(req);
        const text = sanitizeBubbleText(body?.text);
        if (text === '') {
          sendJson(res, 400, { ok: false, error: 'empty-text' });
          return;
        }
        const mood = normalizeMoodName(body?.mood);
        if (mood === undefined) {
          sendJson(res, 400, { ok: false, error: 'invalid-mood' });
          return;
        }
        const rawMs = body?.ms ?? (Number(body?.seconds) > 0 ? Number(body.seconds) * 1000 : undefined);
        const parsedMs = rawMs === undefined ? undefined : Number(rawMs);
        const ms = parsedMs !== undefined && Number.isFinite(parsedMs)
          ? Math.min(30000, Math.max(1000, Math.round(parsedMs)))
          : undefined;
        const force = body?.force !== false;
        await onSay({ text, mood, ms, force });
        sendJson(res, 200, { ok: true, text, mood, ms, force });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch (error) {
      const code = Number(error?.statusCode) || 500;
      sendJson(res, code, { ok: false, error: error?.message || 'internal-error' });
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
  const port = typeof address === 'object' && address ? address.port : 0;
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ port, token, pid: process.pid, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  log(`ipc listening on 127.0.0.1:${port}`);

  return {
    port,
    token,
    file,
    async stop() {
      try {
        const current = JSON.parse(readFileSync(file, 'utf8'));
        if (current?.pid === process.pid) unlinkSync(file);
      } catch {
        /* File already removed or owned by another instance. */
      }
      await new Promise(resolve => server.close(() => resolve()));
    },
  };
}
