// Layered memory model & scoring (pure functions, zero I/O).
export const MEMORY_LAYERS = Object.freeze({
  identity: { label: '身份设定', weight: 1.3, pinned: true },
  user: { label: '主人画像', weight: 1.25, pinned: true },
  principle: { label: '原则约定', weight: 1.25, pinned: true },
  project: { label: '项目信息', weight: 1.1, pinned: false },
  pitfall: { label: '踩过的坑', weight: 1.15, pinned: false },
  fact: { label: '原子事实', weight: 1.05, pinned: false },
  topic: { label: '进行中', weight: 1.0, pinned: false },
  event: { label: '事件', weight: 0.9, pinned: false },
  note: { label: '随手记', weight: 0.8, pinned: false },
  idea: { label: '点子', weight: 0.85, pinned: false },
  todo: { label: '待办', weight: 0.95, pinned: false },
  diary: { label: '日记', weight: 0.7, pinned: false },
});

export const MEMORY_LAYER_NAMES = Object.freeze(Object.keys(MEMORY_LAYERS));
export const PROJECT_KEY_MAX = 24;
export const HALF_LIFE_DAYS = 14;
export const BRIEF_ENTRY_MAX = 180;

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

export function layerOf(entry) {
  const kind = String(entry?.kind ?? '').toLowerCase();
  return Object.hasOwn(MEMORY_LAYERS, kind) ? kind : 'note';
}

export function isPinnedLayer(layer) {
  return MEMORY_LAYERS[layerOf({ kind: layer })]?.pinned === true;
}

export function layerWeight(layer) {
  return MEMORY_LAYERS[layerOf({ kind: layer })]?.weight ?? 0.8;
}

export function layerLabel(layer) {
  return MEMORY_LAYERS[layerOf({ kind: layer })]?.label ?? '随手记';
}

export function projectKeyFromPath(dir) {
  const raw = String(dir ?? '').trim();
  if (raw === '') return '';
  const base = raw.replace(/[/\\]+$/u, '').split(/[/\\]/u).pop() ?? '';
  const key = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, PROJECT_KEY_MAX);
  return PROJECT_KEY_RE.test(key) ? key : '';
}

export function normalizeProjectKey(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === '') return '';
  const key = raw.replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, PROJECT_KEY_MAX);
  return PROJECT_KEY_RE.test(key) ? key : '';
}

export function normalizeLayer(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return MEMORY_LAYER_NAMES.includes(raw) ? raw : '';
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;
const TOKEN_SPLIT_RE = /[^a-z0-9\u3400-\u9fff\uf900-\ufaff]+/gu;
const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff]+/gu;
const MAX_TOKENS = 48;

/** Split text into CJK 2-char bigrams and Latin/number tokens (>= 2 chars). */
export function tokenize(text) {
  const source = String(text ?? '').toLowerCase();
  if (source.trim() === '') return [];
  const tokens = new Set();
  for (const part of source.split(TOKEN_SPLIT_RE)) {
    if (part === '') continue;
    if (CJK_RE.test(part)) {
      for (const run of part.match(CJK_RUN_RE) ?? []) {
        if (run.length === 1) {
          tokens.add(run);
          continue;
        }
        for (let i = 0; i + 1 < run.length; i += 1) tokens.add(run.slice(i, i + 2));
      }
      continue;
    }
    if (part.length >= 2) tokens.add(part);
  }
  return [...tokens].slice(0, MAX_TOKENS);
}

export function keywordScore(text, queryTokens) {
  const tokens = Array.isArray(queryTokens) ? queryTokens : tokenize(queryTokens);
  if (tokens.length === 0) return 0;
  const haystack = String(text ?? '').toLowerCase();
  if (haystack === '') return 0;
  let hits = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) hits += 1;
  }
  return hits / tokens.length;
}

export function recencyScore(at, now = Date.now(), halfLifeDays = HALF_LIFE_DAYS) {
  const ms = Number(at);
  if (!Number.isFinite(ms) || ms <= 0) return 0.5;
  const ageDays = Math.max(0, (Number(now) - ms) / DAY_MS);
  const halfLife = Number(halfLifeDays) > 0 ? Number(halfLifeDays) : HALF_LIFE_DAYS;
  const score = 0.5 ** (ageDays / halfLife);
  return score > 0 ? score : 0;
}

export function scoreEntry(entry, options = {}) {
  const now = Number(options.now) > 0 ? Number(options.now) : Date.now();
  const queryTokens = Array.isArray(options.queryTokens) ? options.queryTokens : tokenize(options.query);
  const project = normalizeProjectKey(options.project);
  const weight = layerWeight(entry?.kind);
  const keyword = queryTokens.length === 0 ? 0 : keywordScore(entry?.text ?? '', queryTokens);
  const recency = recencyScore(entry?.at, now, options.halfLifeDays);
  const entryProject = normalizeProjectKey(entry?.project);
  let projectBoost = 0;
  if (project !== '' && entryProject === project) projectBoost = 0.25;
  else if (project !== '' && entryProject !== '') projectBoost = -0.1;
  const base = queryTokens.length === 0
    ? weight * (0.35 + 0.65 * recency) + projectBoost
    : (0.55 * keyword + 0.30 * recency) * weight + projectBoost;
  return Number(base.toFixed(4));
}

export function rankEntries(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const queryTokens = Array.isArray(options.queryTokens) ? options.queryTokens : tokenize(options.query);
  const scored = list.map(entry => ({ ...entry, score: scoreEntry(entry, { ...options, queryTokens }) }));
  scored.sort((a, b) => b.score - a.score || Number(b.at) - Number(a.at));
  return scored;
}

export function entrySignature(entry) {
  return `${Number(entry?.at) || 0}|${layerOf(entry)}|${String(entry?.text ?? '')}`;
}

export function dedupeEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = String(entry?.text ?? '').trim();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function layerEntries(entries, layer) {
  return entries.filter(entry => layerOf(entry) === layer);
}

export function selectBriefing(entries, options = {}) {
  const now = Number(options.now) > 0 ? Number(options.now) : Date.now();
  const project = normalizeProjectKey(options.project);
  const pinnedLimit = Number(options.pinnedLimit) > 0 ? Number(options.pinnedLimit) : 6;
  const projectLimit = Number(options.projectLimit) > 0 ? Number(options.projectLimit) : 6;
  const recentLimit = Number(options.recentLimit) > 0 ? Number(options.recentLimit) : 5;
  const list = dedupeEntries(entries);
  const inProject = entry => {
    const key = normalizeProjectKey(entry.project);
    return key === '' || key === project;
  };

  const pinnedPool = ['identity', 'user', 'principle'].flatMap(layer => layerEntries(list, layer));
  const pinned = rankEntries(pinnedPool, { project, now }).slice(0, pinnedLimit);

  const projectEntries = project === ''
    ? []
    : rankEntries(
        ['project', 'pitfall', 'fact'].flatMap(layer => layerEntries(list, layer)).filter(inProject),
        { project, now },
      ).slice(0, projectLimit);

  const seen = new Set([...pinned, ...projectEntries].map(entry => entrySignature(entry)));
  const recentPool = project === ''
    ? list.filter(entry => normalizeProjectKey(entry.project) === '')
    : list.filter(inProject);
  const recent = rankEntries(recentPool, { project, now })
    .filter(entry => !seen.has(entrySignature(entry)))
    .slice(0, recentLimit);

  return {
    pinned,
    project: projectEntries,
    recent,
    counts: countLayers(list),
    projectKey: project,
  };
}

export function countLayers(entries) {
  const counts = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    const layer = layerOf(entry);
    counts[layer] = (counts[layer] ?? 0) + 1;
  }
  return counts;
}

function stamp(at) {
  const ms = Number(at);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

function briefLine(entry, max = BRIEF_ENTRY_MAX) {
  const when = stamp(entry.at);
  const label = layerLabel(entry.kind);
  const project = normalizeProjectKey(entry.project);
  const prefix = [when, label, project === '' ? '' : `@${project}`].filter(part => part !== '').join(' · ');
  const text = String(entry.text ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
  const ref = String(entry.ref ?? '').trim();
  const suffix = ref === '' ? '' : `（详见 ${ref}）`;
  return `- ${prefix}｜${text}${suffix}`;
}

export function renderBriefing(brief, options = {}) {
  const max = Number(options.maxPerEntry) > 0 ? Number(options.maxPerEntry) : BRIEF_ENTRY_MAX;
  const sections = [];
  if (brief.pinned.length > 0) {
    sections.push(['【长期设定｜身份 / 主人画像 / 原则】', ...brief.pinned.map(entry => briefLine(entry, max))].join('\n'));
  }
  if (brief.project.length > 0) {
    sections.push(['【本项目相关｜项目信息 / 踩过的坑 / 原子事实】', ...brief.project.map(entry => briefLine(entry, max))].join('\n'));
  }
  if (brief.recent.length > 0) {
    sections.push(['【最近】', ...brief.recent.map(entry => briefLine(entry, max))].join('\n'));
  }
  return sections.join('\n');
}
