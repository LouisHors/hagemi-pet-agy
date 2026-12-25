// Independent companion data path helpers for Hagemi (never touches ~/.dsh or whale-musume).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export const SYNC_VERSION = 1;

export function companionDataDir({ env = process.env, home = homedir() } = {}) {
  const override = typeof env.HAGEMI_DATA_DIR === 'string' ? env.HAGEMI_DATA_DIR.trim() : '';
  if (override !== '') return resolve(override);
  const geminiDir = env.ANTIGRAVITY_GEMINI_DIR || join(home, '.gemini');
  const appDataDir = resolve(geminiDir, env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
  return join(appDataDir, 'hagemi-pet');
}

export const profileFile = (dataDir = companionDataDir()) => join(dataDir, 'profile.json');
export const deviceFile = (dataDir = companionDataDir()) => join(dataDir, 'device.json');
export const syncConfigFile = (dataDir = companionDataDir()) => join(dataDir, 'sync.json');
export const interactionsFile = (dataDir = companionDataDir()) => join(dataDir, 'interactions.json');
export const ipcFile = (dataDir = companionDataDir()) => join(dataDir, 'ipc.json');
export const hookStateFile = (dataDir = companionDataDir()) => join(dataDir, 'hook-state.json');

export function readSyncConfig(dataDir = companionDataDir()) {
  try {
    const body = JSON.parse(readFileSync(syncConfigFile(dataDir), 'utf8'));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
    if (body.version !== SYNC_VERSION || body.enabled !== true) return null;
    const rawDir = typeof body.dir === 'string' ? body.dir.trim() : '';
    if (rawDir === '' || !isAbsolute(rawDir)) return null;
    return {
      version: SYNC_VERSION,
      enabled: true,
      dir: resolve(rawDir),
    };
  } catch {
    return null;
  }
}

export function syncedProfileFile(dataDir = companionDataDir()) {
  const sync = readSyncConfig(dataDir);
  return sync !== null ? join(sync.dir, 'profile.json') : null;
}

export function memoryDir(dataDir = companionDataDir()) {
  const sync = readSyncConfig(dataDir);
  if (sync !== null) return join(sync.dir, 'memory');
  return join(dataDir, 'memory');
}

export function memorySearchDirs(dataDir = companionDataDir()) {
  const primary = memoryDir(dataDir);
  const local = join(dataDir, 'memory');
  return primary === local ? [primary] : [primary, local];
}
