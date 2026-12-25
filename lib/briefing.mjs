// Builds the 3-tier memory + wiki card + pet interaction briefing for hooks.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { countLayers, MEMORY_LAYER_NAMES, projectKeyFromPath, renderBriefing, selectBriefing } from './memory.mjs';
import { MEMORY_SCAN_LIMIT, readMemoryEntries } from './memory-store.mjs';
import { companionDataDir } from './paths.mjs';
import { activeMoodOverride, readInteractions, readProfile } from './profile-store.mjs';
import { wikiCardBlock } from './wiki-card.mjs';

const RECENT_LIMIT = 5;
const PINNED_LIMIT = 6;
const PROJECT_LIMIT = 6;

export function buildMemoryBriefing({
  dataDir = companionDataDir(),
  cwd = '',
  workspacePaths = [],
  now = Date.now(),
  sinceSeq = 0,
  home = homedir(),
} = {}) {
  const projectDir = (typeof cwd === 'string' && cwd.trim() !== '')
    ? cwd.trim()
    : (Array.isArray(workspacePaths) && typeof workspacePaths[0] === 'string' ? workspacePaths[0].trim() : '');
  const project = projectKeyFromPath(projectDir);

  const profile = readProfile(dataDir);
  const entries = readMemoryEntries({ dataDir, limit: MEMORY_SCAN_LIMIT });
  const brief = selectBriefing(entries, {
    project,
    pinnedLimit: PINNED_LIMIT,
    projectLimit: PROJECT_LIMIT,
    recentLimit: RECENT_LIMIT,
    now,
  });
  const briefText = renderBriefing(brief);
  const layers = countLayers(entries);
  const layerSummary = MEMORY_LAYER_NAMES
    .filter(layer => (layers[layer] ?? 0) > 0)
    .map(layer => `${layer} ${layers[layer]}`)
    .join(' / ');

  const selfName = profile['hagemi:selfName'] || '哈基米';
  const userTitle = profile['hagemi:userTitle'] || '主人';
  const title = profile['hagemi:title'] || '星光猫耳娘';
  const level = profile['hagemi:level'] || '1';
  const mood = profile['hagemi:mood'] || '元气';
  const affinity = profile['hagemi:affinity'] || '0';
  const moodNow = activeMoodOverride(profile, now);
  const moodLine = moodNow === null
    ? ''
    : `桌宠当前情绪立绘：${moodNow.pose}${moodNow.label === '' ? '' : `（${moodNow.label}）`}，约 ${moodNow.seconds} 秒后自动恢复。`;

  const moodKey = moodNow === null ? '' : `${moodNow.pose}:${moodNow.until}:${moodNow.label}`;

  let wikiBlock = '';
  try {
    const wiki = wikiCardBlock({ root: profile['hagemi:wikiRoot'], home, projectKey: project, now });
    if (wiki.ok && wiki.lines.length > 0) {
      wikiBlock = [`【知识库（只读项目卡）】${wiki.root}`, ...wiki.lines].join('\n');
    }
  } catch {
    wikiBlock = '';
  }

  const interactions = readInteractions(dataDir);
  const unread = (interactions.events || []).filter(ev => Number(ev.seq) > Number(sinceSeq || 0)).slice(-3);
  const recentInteractions = (interactions.events || []).slice(-2);

  const sharedTail = [
    briefText === '' ? '记忆库还是空的。' : briefText,
    wikiBlock,
    layerSummary === '' ? '' : `记忆分层条数：${layerSummary}。`,
    '背景信息不要逐条复述。学到稳定设定/项目坑/事实用 hagemi_remember，翻旧账用 hagemi_recall，情绪起伏可调 hagemi_mood / hagemi_say。',
  ].filter(line => line !== '');

  const hashLines = [
    `以下是「${selfName}」（${title}）与${userTitle}的独立档案和记忆（保存在本机 Antigravity 目录，与隔壁鲸鱼娘完全隔离）。`,
    `称呼用户：${userTitle}；心情：${mood}${project === '' ? '' : `；当前项目：${project}`}。`,
    moodKey,
    ...sharedTail,
  ].filter(line => line !== '');

  const hash = createHash('sha1').update(hashLines.join('\n')).digest('hex');

  const deltaLines = unread.length > 0
    ? ['【桌宠动态】', ...unread.map(ev => `- ${ev.summary}`), `（当前等级 ${level} · 羁绊 ${affinity}）`]
    : [];
  const deltaText = deltaLines.join('\n');

  const fullLines = [
    `以下是「${selfName}」（${title}）与${userTitle}的独立档案和记忆（保存在本机 Antigravity 目录，与隔壁鲸鱼娘完全隔离）。`,
    `称呼用户：${userTitle}；等级：${level}；心情：${mood}；羁绊：${affinity}${project === '' ? '' : `；当前项目：${project}`}。`,
    moodLine,
    ...sharedTail,
  ].filter(line => line !== '');
  if (recentInteractions.length > 0) {
    fullLines.push('【最近桌宠互动】', ...recentInteractions.map(ev => `- ${ev.summary}`));
  }

  return {
    fullText: fullLines.join('\n'),
    deltaText,
    hash,
    latestSeq: Number(interactions.seq) || 0,
    project,
  };
}
