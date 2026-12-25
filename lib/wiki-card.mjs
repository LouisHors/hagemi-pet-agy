// Strictly read-only scanner for local code-wiki project cards (never writes to wiki/).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_WIKI_ROOT = '~/hors/my-code-wiki';
export const WIKI_CARD_TTL_MS = 60_000;
export const WIKI_CARD_MAX_OTHERS = 4;
export const WIKI_CARD_TITLE_MAX = 3;

const cache = new Map();

export function resolveWikiRoot(raw = DEFAULT_WIKI_ROOT, home = homedir()) {
  const input = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : DEFAULT_WIKI_ROOT;
  const expanded = input === '~'
    ? home
    : /^~[/\\]/u.test(input)
      ? path.join(home, ...input.slice(2).split(/[/\\]+/u).filter(Boolean))
      : input;
  const resolved = path.resolve(expanded);
  try {
    if (statSync(resolved).isDirectory()) return { ok: true, root: resolved };
    return { ok: false, root: resolved, error: '知识库路径不是目录' };
  } catch {
    return { ok: false, root: resolved, error: '知识库目录不存在' };
  }
}

function normalizeSlug(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

function readHead(file) {
  try {
    return readFileSync(file, 'utf8').slice(0, 1200);
  } catch {
    return '';
  }
}

function frontmatterDay(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text);
  if (match === null) return '';
  const fields = match[1];
  const updated = /^\s*updated\s*:\s*(\S+)/mu.exec(fields);
  const date = /^\s*date\s*:\s*(\S+)/mu.exec(fields);
  const raw = (updated ?? date)?.[1] ?? '';
  return /^\d{4}-\d{2}-\d{2}/u.test(raw) ? raw.slice(0, 10) : '';
}

function heading(text) {
  const match = /^#\s+(.+)$/mu.exec(text);
  return match === null ? '' : match[1].trim().slice(0, 40);
}

function collectPages(dir, depth = 0) {
  const pages = [];
  if (depth > 2) return pages;
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return pages;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const full = path.join(dir, name);
    let stat = null;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      pages.push(...collectPages(full, depth + 1));
    } else if (name.toLowerCase().endsWith('.md')) {
      pages.push({ full, mtimeMs: stat.mtimeMs });
    }
  }
  return pages;
}

function buildSingleFileCard(slug, file) {
  let stat = null;
  try {
    stat = statSync(file);
  } catch {
    return null;
  }
  const text = readHead(file);
  const day = frontmatterDay(text);
  const updated = day !== '' ? day : new Date(stat.mtimeMs).toISOString().slice(0, 10);
  const title = heading(text);
  return { slug, pages: 1, updated, titles: title === '' ? [] : [title], dir: file };
}

function buildCard(slug, dir) {
  const pages = collectPages(dir);
  if (pages.length === 0) return null;
  let updated = '';
  let updatedMs = Number.NEGATIVE_INFINITY;
  const titles = [];
  for (const page of pages) {
    if (page.mtimeMs > updatedMs) updatedMs = page.mtimeMs;
    const text = readHead(page.full);
    const day = frontmatterDay(text);
    if (day !== '' && day > updated) updated = day;
    const title = heading(text);
    if (title !== '') titles.push(title);
  }
  if (updated === '' && Number.isFinite(updatedMs)) updated = new Date(updatedMs).toISOString().slice(0, 10);
  return { slug, pages: pages.length, updated, titles: titles.slice(0, WIKI_CARD_TITLE_MAX), dir };
}

export function readWikiCards({ root, home = homedir(), now = Date.now(), force = false } = {}) {
  const state = resolveWikiRoot(root, home);
  if (state.ok !== true) return { ok: false, root: state.root, cards: [], reason: state.error };
  const resolved = state.root;
  const hit = cache.get(resolved);
  if (!force && hit !== undefined && now - hit.at < WIKI_CARD_TTL_MS) return hit.value;

  const projectsDir = path.join(resolved, 'wiki', 'projects');
  const cards = [];
  let names = [];
  try {
    names = readdirSync(projectsDir);
  } catch {
    const value = { ok: false, root: resolved, cards: [], reason: '知识库里还没有 wiki/projects/' };
    cache.set(resolved, { at: now, value });
    return value;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const full = path.join(projectsDir, name);
    let stat = null;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    const slug = normalizeSlug(name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name);
    if (slug === '') continue;
    if (stat.isDirectory()) {
      const card = buildCard(slug, full);
      if (card !== null) cards.push(card);
    } else if (name.toLowerCase().endsWith('.md')) {
      const card = buildSingleFileCard(slug, full);
      if (card !== null) cards.push(card);
    }
  }
  cards.sort((a, b) => (a.updated === b.updated ? a.slug.localeCompare(b.slug) : a.updated < b.updated ? 1 : -1));
  const value = { ok: true, root: resolved, cards };
  cache.set(resolved, { at: now, value });
  return value;
}

export function pickWikiCard(cards, projectKey) {
  const key = normalizeSlug(projectKey);
  if (key === '' || !Array.isArray(cards)) return null;
  return (
    cards.find(card => card.slug === key) ??
    cards.find(card => card.slug.includes(key) || key.includes(card.slug)) ??
    null
  );
}

export function renderWikiCardLine(card) {
  if (card === null || card === undefined) return '';
  const extra = card.titles.length > 0 ? `（${card.titles.join(' / ')}）` : '';
  return `${card.slug}：${card.pages} 页 · 最近 ${card.updated || '未知'}${extra}`;
}

export function wikiCardBlock({ root, home = homedir(), projectKey = '', now = Date.now(), force = false } = {}) {
  const state = readWikiCards({ root, home, now, force });
  if (state.ok !== true || state.cards.length === 0) return { ok: false, root: state.root, lines: [] };
  const current = pickWikiCard(state.cards, projectKey);
  const others = state.cards
    .filter(card => card !== current)
    .slice(0, WIKI_CARD_MAX_OTHERS)
    .map(card => `${card.slug}(${card.pages})`);
  const lines = [];
  if (current !== null) {
    lines.push(`- 本项目：${renderWikiCardLine(current)}`);
  } else if (projectKey) {
    lines.push('- 本项目：知识库里还没有这一页');
  }
  if (others.length > 0) {
    const remaining = state.cards.length - (current === null ? 0 : 1);
    const more = remaining - others.length;
    lines.push(`- 其它：${others.join(' / ')}${more > 0 ? ` 等 ${remaining} 个` : ''}`);
  }
  return { ok: true, root: state.root, lines };
}
