// Independent companion profile & pet interaction state for Hagemi.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { companionDataDir, interactionsFile, profileFile, syncedProfileFile } from './paths.mjs';

export const MAX_BYTES = 256 * 1024;
export const MAX_VALUE_CHARS = 20000;
const KEY_RE = /^hagemi:[A-Za-z0-9_:.\-]{1,80}$/;
const POSE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const LOCAL_ONLY_PREF_NAMES = Object.freeze([
  'hagemi:moodPose',
  'hagemi:moodUntil',
  'hagemi:moodLabel',
]);
const LOCAL_ONLY_SET = new Set(LOCAL_ONLY_PREF_NAMES);

export const SAFE_PREF_KEYS = Object.freeze([
  'selfName',
  'userTitle',
  'title',
  'mood',
  'affinity',
  'level',
  'wikiRoot',
  'moodPose',
  'moodUntil',
  'moodLabel',
]);

export const SAFE_PREF_NAMES = Object.freeze(SAFE_PREF_KEYS.map(key => `hagemi:${key}`));

export const DEFAULT_PROFILE = Object.freeze({
  'hagemi:selfName': '哈基米',
  'hagemi:userTitle': '主人',
  'hagemi:title': '星光猫耳娘',
  'hagemi:mood': '元气',
  'hagemi:affinity': '0',
  'hagemi:level': '1',
  'hagemi:wikiRoot': '~/hors/my-code-wiki',
});

export function isValidKey(key) {
  return typeof key === 'string' && KEY_RE.test(key);
}

export function sanitizeProfile(raw, options = {}) {
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_BYTES;
  const out = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!isValidKey(key)) continue;
    if (typeof value !== 'string' || value.length > MAX_VALUE_CHARS) continue;
    out[key] = value;
  }
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > maxBytes) return {};
  return out;
}

function readRawProfile(file) {
  try {
    const body = JSON.parse(readFileSync(file, 'utf8'));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return {};
    const raw = body.prefs && typeof body.prefs === 'object' && !Array.isArray(body.prefs) ? body.prefs : body;
    return sanitizeProfile(raw);
  } catch {
    return {};
  }
}

function atomicWriteJson(file, payload) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function splitSyncPrefs(prefs) {
  const shared = {};
  const local = {};
  for (const [key, value] of Object.entries(prefs)) {
    if (LOCAL_ONLY_SET.has(key)) local[key] = value;
    else shared[key] = value;
  }
  return { shared, local };
}

export function readProfile(dataDir = companionDataDir()) {
  const localSaved = readRawProfile(profileFile(dataDir));
  const syncFile = syncedProfileFile(dataDir);
  if (syncFile === null) return { ...DEFAULT_PROFILE, ...localSaved };
  const { shared } = splitSyncPrefs(readRawProfile(syncFile));
  return { ...DEFAULT_PROFILE, ...localSaved, ...shared };
}

export function mergeProfile(dataDir = companionDataDir(), patch = {}, options = {}) {
  const incoming = sanitizeProfile(patch, options);
  const localFile = profileFile(dataDir);
  const localSaved = readRawProfile(localFile);
  if (Object.keys(incoming).length === 0) {
    return { prefs: readProfile(dataDir), count: 0, written: false };
  }

  const maxTotal = (options.maxBytes ?? MAX_BYTES) + 4096;
  const syncFile = syncedProfileFile(dataDir);
  if (syncFile === null) {
    const nextSaved = { ...localSaved, ...incoming };
    const text = `${JSON.stringify({ savedAt: new Date().toISOString(), prefs: nextSaved }, null, 2)}\n`;
    if (Buffer.byteLength(text, 'utf8') > maxTotal) {
      return { prefs: { ...DEFAULT_PROFILE, ...localSaved }, count: 0, written: false };
    }
    atomicWriteJson(localFile, { savedAt: new Date().toISOString(), prefs: nextSaved });
    return { prefs: { ...DEFAULT_PROFILE, ...nextSaved }, count: Object.keys(incoming).length, written: true };
  }

  const { shared: sharedPatch, local: localPatch } = splitSyncPrefs(incoming);
  let written = false;

  if (Object.keys(sharedPatch).length > 0) {
    const syncSaved = splitSyncPrefs(readRawProfile(syncFile)).shared;
    const baseShared = Object.keys(syncSaved).length > 0 ? syncSaved : splitSyncPrefs(localSaved).shared;
    const nextShared = { ...baseShared, ...sharedPatch };
    const text = `${JSON.stringify({ savedAt: new Date().toISOString(), prefs: nextShared }, null, 2)}\n`;
    if (Buffer.byteLength(text, 'utf8') <= maxTotal) {
      atomicWriteJson(syncFile, { savedAt: new Date().toISOString(), prefs: nextShared });
      written = true;
    }
  }

  if (Object.keys(localPatch).length > 0) {
    const nextLocal = { ...localSaved, ...localPatch };
    const text = `${JSON.stringify({ savedAt: new Date().toISOString(), prefs: nextLocal }, null, 2)}\n`;
    if (Buffer.byteLength(text, 'utf8') <= maxTotal) {
      atomicWriteJson(localFile, { savedAt: new Date().toISOString(), prefs: nextLocal });
      written = true;
    }
  }

  return { prefs: readProfile(dataDir), count: written ? Object.keys(incoming).length : 0, written };
}

export function safeProfile(profile) {
  const out = {};
  for (const key of SAFE_PREF_NAMES) {
    if (typeof profile?.[key] === 'string') out[key] = profile[key];
  }
  return out;
}

export function normalizeMoodPose(value) {
  if (typeof value !== 'string') return '';
  const pose = value.trim().toLowerCase();
  return POSE_RE.test(pose) ? pose : '';
}

export function normalizeMoodSeconds(value, fallback = 12) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(600, Math.max(1, Math.round(num)));
}

export function activeMoodOverride(profile, now = Date.now()) {
  const pose = normalizeMoodPose(profile?.['hagemi:moodPose']);
  const until = Number(profile?.['hagemi:moodUntil']);
  if (pose === '' || !Number.isFinite(until) || until <= now) return null;
  return {
    pose,
    until,
    seconds: Math.max(1, Math.ceil((until - now) / 1000)),
    label: String(profile?.['hagemi:moodLabel'] ?? '').trim().slice(0, 40),
  };
}

export function setMoodOverride(dataDir = companionDataDir(), { pose, seconds = 12, label = '', now = Date.now() } = {}) {
  const normalized = normalizeMoodPose(pose);
  if (normalized === '') throw new Error('pose 不能为空');
  const duration = normalizeMoodSeconds(seconds);
  const base = Number.isFinite(now) ? now : Date.now();
  const patch = {
    'hagemi:moodPose': normalized,
    'hagemi:moodUntil': String(Math.floor(base) + duration * 1000),
    'hagemi:moodLabel': String(label ?? '').trim().slice(0, 40),
  };
  mergeProfile(dataDir, patch);
  return {
    pose: normalized,
    seconds: duration,
    until: Number(patch['hagemi:moodUntil']),
    label: patch['hagemi:moodLabel'],
  };
}

export function clearMoodOverride(dataDir = companionDataDir()) {
  mergeProfile(dataDir, {
    'hagemi:moodPose': '',
    'hagemi:moodUntil': '0',
    'hagemi:moodLabel': '',
  });
}

const INTERACTION_SUMMARIES = {
  pet: '主人摸了摸你的头（好感提升）',
  coax: '被主人顺毛哄好啦（好感提升）',
  talk: '主人双击了你想听你说话',
  poke: '主人戳了你一下',
  annoyed: '被主人一直戳，耳朵压低了',
  puffed: '被主人戳得鼓起脸颊了',
  redhot: '被主人戳到炸毛了！',
  sulk: '背过身去生闷气了，在等主人摸头哄好',
  shaken: '被主人拎着晃得头晕眼花',
  grab: '被主人拎起来啦',
};

const AFFINITY_GAIN = { pet: 2, coax: 1, talk: 1 };
const MAX_INTERACTIONS = 20;

export function readInteractions(dataDir = companionDataDir()) {
  const fallback = { seq: 0, updatedAt: 0, lastQuotaPercent: null, lastState: '', events: [] };
  try {
    const body = JSON.parse(readFileSync(interactionsFile(dataDir), 'utf8'));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return fallback;
    return {
      seq: Number.isFinite(Number(body.seq)) ? Number(body.seq) : 0,
      updatedAt: Number.isFinite(Number(body.updatedAt)) ? Number(body.updatedAt) : 0,
      lastQuotaPercent: Number.isFinite(Number(body.lastQuotaPercent)) ? Number(body.lastQuotaPercent) : null,
      lastState: typeof body.lastState === 'string' ? body.lastState : '',
      events: Array.isArray(body.events) ? body.events.slice(-MAX_INTERACTIONS) : [],
    };
  } catch {
    return fallback;
  }
}

export function recordInteraction(
  dataDir = companionDataDir(),
  { kind, summary = '', quotaPercent = null, state = '', at = Date.now() } = {},
) {
  const cleanKind = String(kind ?? '').trim().toLowerCase();
  if (cleanKind === '') return readInteractions(dataDir);
  const current = readInteractions(dataDir);
  const seq = current.seq + 1;
  const event = {
    seq,
    kind: cleanKind,
    summary: String(summary || INTERACTION_SUMMARIES[cleanKind] || `桌宠互动：${cleanKind}`).slice(0, 160),
    at: Number(at) > 0 ? Number(at) : Date.now(),
  };
  const next = {
    seq,
    updatedAt: event.at,
    lastQuotaPercent: Number.isFinite(Number(quotaPercent)) ? Number(quotaPercent) : current.lastQuotaPercent,
    lastState: typeof state === 'string' && state !== '' ? state : current.lastState,
    events: [...current.events, event].slice(-MAX_INTERACTIONS),
  };
  try {
    atomicWriteJson(interactionsFile(dataDir), next);
  } catch {
    /* Non-fatal if recording interaction fails. */
  }

  const gain = AFFINITY_GAIN[cleanKind] || 0;
  if (gain > 0) {
    const profile = readProfile(dataDir);
    const prevAffinity = Math.max(0, Number(profile['hagemi:affinity']) || 0);
    const affinity = prevAffinity + gain;
    const level = 1 + Math.floor(affinity / 25);
    mergeProfile(dataDir, {
      'hagemi:affinity': String(affinity),
      'hagemi:level': String(level),
    });
  }
  return next;
}
