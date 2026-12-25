// Per-day per-device Markdown persistence for Hagemi's independent layered memory.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLayer, normalizeProjectKey, rankEntries } from './memory.mjs';
import { companionDataDir, deviceFile, memoryDir, memorySearchDirs } from './paths.mjs';

export const DEVICE_TAG_ENV = 'HAGEMI_DEVICE_TAG';
export const MEMORY_FILE_RE = /^(\d{4})(\d{2})(\d{2})-(.+)\.md$/;
export const TAG_MAX = 32;
export const ENTRY_TEXT_MAX = 4000;
export const MEMORY_SCAN_LIMIT = 1200;
export const META_KEYS = ['project', 'origin', 'ref'];
export const MEMORY_ORIGINS = ['chat', 'wiki', 'pet', 'dream', 'session'];

const HEADING_RE = /^##\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*·\s*([A-Za-z0-9_-]{1,24})(?:\s*·\s*([a-zA-Z0-9_-]{1,24}))?\s*$/u;
const KIND_RE = /^[A-Za-z0-9_-]{1,24}$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const META_VALUE_RE = /^[^\s<>]{1,200}$/u;
const pad2 = n => String(n).padStart(2, '0');

export function dayOf(ms) {
  const d = ms instanceof Date ? ms : new Date(Number(ms) || 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function timeOf(ms) {
  const d = ms instanceof Date ? ms : new Date(Number(ms) || 0);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function atOf(day, hours, minutes, seconds = 0) {
  const match = DAY_RE.exec(String(day ?? ''));
  if (match === null) return 0;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return 0;
  const ms = new Date(year, month - 1, date, hours, minutes, seconds).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function normalizeTag(raw) {
  const text = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.(local|lan|home)$/u, '')
    .replace(/[\s/\\:*?"<>|]+/gu, '-')
    .replace(/-{2,}/gu, '-')
    .replace(/^[-.]+|[-.]+$/gu, '');
  return text.slice(0, TAG_MAX);
}

function deriveTag(hostname) {
  const fromHost = normalizeTag(hostname ?? '');
  if (fromHost !== '') return fromHost;
  try {
    const user = normalizeTag(os.userInfo?.().username ?? '');
    return user === '' ? 'device' : `${user}-device`;
  } catch {
    return 'device';
  }
}

function readJsonFile(file) {
  try {
    const body = JSON.parse(readFileSync(file, 'utf8'));
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

export function readDevice(dataDir = companionDataDir()) {
  const body = readJsonFile(deviceFile(dataDir));
  return { tag: normalizeTag(body.tag) };
}

export function updateDevice(dataDir = companionDataDir(), patch = {}) {
  const file = deviceFile(dataDir);
  const next = { ...readJsonFile(file), ...patch, version: 1 };
  if ('tag' in patch) next.tag = normalizeTag(patch.tag);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    /* Non-fatal if device cache cannot persist. */
  }
  return readDevice(dataDir);
}

export function deviceTag(dataDir = companionDataDir(), options = {}) {
  const envTag = normalizeTag(process.env[DEVICE_TAG_ENV] ?? '');
  if (envTag !== '') return envTag;
  const optionsTag = normalizeTag(options.tag ?? '');
  if (optionsTag !== '') return optionsTag;
  const stored = readDevice(dataDir);
  if (stored.tag !== '') return stored.tag;
  const tag = deriveTag(options.hostname ?? os.hostname());
  updateDevice(dataDir, { tag, createdAt: new Date().toISOString() });
  return tag;
}

export function memoryFileName(day, tag) {
  const digits = String(day ?? '').replace(/-/gu, '');
  return `${digits}-${normalizeTag(tag) || 'device'}.md`;
}

export function listMemoryFiles(dataDir = companionDataDir()) {
  const files = [];
  const seenNames = new Set();
  for (const dir of memorySearchDirs(dataDir)) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith('.') || !name.endsWith('.md')) continue;
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      files.push(path.join(dir, name));
    }
  }
  files.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return files;
}

export function renderFileHeader(day, tag) {
  const cleanTag = normalizeTag(tag) || 'device';
  return [
    '---',
    `day: ${day}`,
    `device: ${cleanTag}`,
    '---',
    '',
    `# ${day} · ${cleanTag}`,
    '',
    '',
  ].join('\n');
}

export function normalizeMetaValue(key, value) {
  const raw = String(value ?? '').trim();
  if (raw === '' || !META_VALUE_RE.test(raw)) return '';
  if (key === 'project') return KIND_RE.test(raw) ? raw : '';
  return raw;
}

export function normalizeOrigin(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return MEMORY_ORIGINS.includes(raw) ? raw : '';
}

export function renderSection(entry) {
  const at = Number(entry?.at) > 0 ? Number(entry.at) : Date.now();
  const kind = KIND_RE.test(String(entry?.kind ?? '')) ? String(entry.kind) : 'note';
  const text = String(entry?.text ?? '').replace(/\r\n/g, '\n').trim();
  const parts = [];
  for (const key of META_KEYS) {
    const value = normalizeMetaValue(key, entry?.[key]);
    if (value !== '') parts.push(`${key}=${value}`);
  }
  const body = parts.length === 0 ? text : `${text}\n\n<!-- memory: ${parts.join(' ')} -->`;
  return `## ${timeOf(at)} · ${kind}\n\n${body}\n`;
}

export function splitTrailingMeta(raw) {
  let text = String(raw ?? '').trimEnd();
  const meta = { project: '', origin: '', ref: '' };
  for (;;) {
    const match = /(?:^|\n)\s*<!--\s*(memory|project):\s*([\s\S]*?)\s*-->\s*$/u.exec(text);
    if (match === null) break;
    const payload = match[2].trim();
    text = text.slice(0, match.index);
    if (match[1] === 'project') {
      const value = normalizeMetaValue('project', payload);
      if (value !== '' && meta.project === '') meta.project = value;
      continue;
    }
    for (const token of payload.split(/\s+/u)) {
      const eq = token.indexOf('=');
      if (eq <= 0) continue;
      const key = token.slice(0, eq);
      if (!META_KEYS.includes(key)) continue;
      const value = normalizeMetaValue(key, token.slice(eq + 1));
      if (value !== '' && meta[key] === '') meta[key] = value;
    }
  }
  return { text: text.trim(), meta };
}

export function parseMemoryMarkdown(content, options = {}) {
  const fallbackDay = DAY_RE.test(String(options.day ?? '')) ? String(options.day) : '';
  const device = normalizeTag(options.device ?? '');
  const lines = String(content ?? '').replace(/\r?\n/gu, '\n').split('\n');
  const entries = [];
  let current = null;
  const flush = () => {
    if (current === null) return;
    const split = splitTrailingMeta(current.lines.join('\n'));
    const text = split.text.slice(0, ENTRY_TEXT_MAX);
    if (text !== '') {
      const entry = {
        at: atOf(current.day, current.hours, current.minutes, current.seconds),
        day: current.day,
        kind: current.kind,
        text,
        device,
      };
      const project = split.meta.project || current.project;
      if (project !== '') entry.project = project;
      if (split.meta.origin !== '') entry.origin = split.meta.origin;
      if (split.meta.ref !== '') entry.ref = split.meta.ref;
      entries.push(entry);
    }
    current = null;
  };

  let inFrontmatter = false;
  let day = fallbackDay;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') {
        inFrontmatter = false;
        continue;
      }
      const dayMatch = /^day:\s*(\d{4}-\d{2}-\d{2})\s*$/u.exec(line.trim());
      if (dayMatch !== null) day = dayMatch[1];
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      flush();
      current = {
        day: day || fallbackDay,
        hours: Number(heading[1]),
        minutes: Number(heading[2]),
        seconds: Number(heading[3] ?? 0),
        kind: heading[4].toLowerCase(),
        project: heading[5] ? normalizeMetaValue('project', heading[5]) : '',
        lines: [],
      };
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  flush();
  return entries;
}

export function appendMemoryEntry(entry, { dataDir = companionDataDir(), tag } = {}) {
  const at = Number(entry?.at) > 0 ? Number(entry.at) : Date.now();
  const day = DAY_RE.test(String(entry?.day ?? '')) ? String(entry.day) : dayOf(at);
  const usedTag = normalizeTag(tag) || deviceTag(dataDir);
  const dir = memoryDir(dataDir);
  const file = path.join(dir, memoryFileName(day, usedTag));
  const section = renderSection({ ...entry, at });
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(file, `${renderFileHeader(day, usedTag)}${section}`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    appendFileSync(file, `\n${section}`, 'utf8');
  }
  return { file, day, tag: usedTag };
}

export function readMemoryEntries({ dataDir = companionDataDir(), limit = MEMORY_SCAN_LIMIT } = {}) {
  const entries = [];
  for (const file of listMemoryFiles(dataDir)) {
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const match = MEMORY_FILE_RE.exec(path.basename(file));
    const fallbackDay = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
    const device = match ? match[4] : '';
    entries.push(...parseMemoryMarkdown(raw, { day: fallbackDay, device }));
  }
  entries.sort((a, b) => Number(a.at) - Number(b.at));
  const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : MEMORY_SCAN_LIMIT;
  return entries.slice(-cap);
}

export function rememberEntry(args = {}, { dataDir = companionDataDir(), now = Date.now(), tag } = {}) {
  const text = String(args.text ?? '').slice(0, ENTRY_TEXT_MAX).trim();
  if (text === '') throw new Error('text 不能为空');
  const kind = normalizeLayer(args.kind) || (typeof args.kind === 'string' && args.kind.trim() !== '' ? args.kind.trim().toLowerCase() : 'note');
  const project = normalizeProjectKey(args.project);
  const ref = normalizeMetaValue('ref', args.ref);
  const origin = normalizeOrigin(args.origin);
  const at = Number(now) > 0 ? Number(now) : Date.now();
  const targetDay = dayOf(at);

  const existing = readMemoryEntries({ dataDir, limit: MEMORY_SCAN_LIMIT });
  const duplicate = existing.some(
    entry =>
      entry.kind === kind &&
      entry.text === text &&
      normalizeProjectKey(entry.project) === project &&
      (entry.day || dayOf(entry.at)) === targetDay,
  );
  if (duplicate) {
    return {
      added: false,
      count: existing.length,
      entry: { at, day: targetDay, kind, text, project, ref, origin },
    };
  }

  const record = { at, day: targetDay, kind, text };
  if (project !== '') record.project = project;
  if (ref !== '') record.ref = ref;
  if (origin !== '') record.origin = origin;
  appendMemoryEntry(record, { dataDir, tag });
  const updated = readMemoryEntries({ dataDir, limit: MEMORY_SCAN_LIMIT });
  return { added: true, count: updated.length, entry: record };
}

export function recallEntries(args = {}, { dataDir = companionDataDir(), now = Date.now() } = {}) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const kind = normalizeLayer(args.kind) || '';
  const project = normalizeProjectKey(args.project);
  const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 40);
  const pool = readMemoryEntries({ dataDir, limit: MEMORY_SCAN_LIMIT }).filter(entry => {
    if (kind !== '' && entry.kind !== kind) return false;
    if (project !== '' && normalizeProjectKey(entry.project) !== project) return false;
    return true;
  });
  const ranked = rankEntries(pool, { query, project, now }).slice(0, limit);
  return {
    entries: ranked.map(entry => ({
      at: Number(entry.at) || 0,
      day: String(entry.day ?? ''),
      kind: String(entry.kind ?? ''),
      text: String(entry.text ?? ''),
      project: String(entry.project ?? ''),
      ref: String(entry.ref ?? ''),
      origin: String(entry.origin ?? ''),
      score: Number(entry.score ?? 0),
    })),
    count: ranked.length,
  };
}
