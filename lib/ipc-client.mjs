// Loopback HTTP IPC client for talking to the running Hagemi pet sidecar.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { companionDataDir, ipcFile } from './paths.mjs';

export function readIpcInfo(dataDir = companionDataDir()) {
  try {
    const body = JSON.parse(readFileSync(ipcFile(dataDir), 'utf8'));
    if (body === null || typeof body !== 'object') return null;
    const port = Number(body.port);
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!Number.isInteger(port) || port < 1 || port > 65535 || token === '') return null;
    return { port, token, pid: Number(body.pid) || 0 };
  } catch {
    return null;
  }
}

export function callSidecarIpc(
  dataDir = companionDataDir(),
  { method = 'GET', path = '/status', body = undefined, timeoutMs = 1500 } = {},
) {
  const info = readIpcInfo(dataDir);
  if (!info) return Promise.resolve({ ok: false, offline: true, error: 'sidecar-ipc-unavailable' });

  return new Promise(resolve => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      Authorization: `Bearer ${info.token}`,
    };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = request(
      {
        hostname: '127.0.0.1',
        port: info.port,
        method,
        path,
        headers,
      },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = { raw: text };
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ ok: true, status: res.statusCode, data: parsed });
          } else {
            resolve({ ok: false, offline: false, status: res.statusCode, error: parsed?.error || `http-${res.statusCode}`, data: parsed });
          }
        });
      },
    );

    req.on('error', error => {
      resolve({ ok: false, offline: true, error: error.code || error.message });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'));
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}
