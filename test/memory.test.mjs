import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  projectKeyFromPath,
  rankEntries,
  renderBriefing,
  scoreEntry,
  selectBriefing,
  tokenize,
} from '../lib/memory.mjs';
import {
  listMemoryFiles,
  memoryFileName,
  parseMemoryMarkdown,
  readMemoryEntries,
  recallEntries,
  rememberEntry,
} from '../lib/memory-store.mjs';
import { companionDataDir, profileFile, SYNC_VERSION, syncConfigFile, syncedProfileFile } from '../lib/paths.mjs';
import { mergeProfile, readProfile, setMoodOverride } from '../lib/profile-store.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-memory-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('companionDataDir keeps Hagemi isolated from dsh-whale-musume', () => {
  const defaultDir = companionDataDir({ env: {}, home: '/Users/demo' });
  assert.equal(defaultDir, resolve('/Users/demo', '.gemini', 'antigravity', 'hagemi-pet'));
  assert.ok(!defaultDir.includes('whale'));
  assert.ok(!defaultDir.includes('.dsh'));
});

test('tokenize splits CJK bigrams and Latin words cleanly', () => {
  const tokens = tokenize('星光猫耳娘 Antigravity 记忆分层 v2');
  assert.deepEqual(tokens, ['星光', '光猫', '猫耳', '耳娘', 'antigravity', '记忆', '忆分', '分层', 'v2']);
  assert.deepEqual(tokenize('喵'), ['喵']);
  assert.deepEqual(tokenize('a'), []);
});

test('scoreEntry and rankEntries weigh keywords, recency, layer weight, and project boost', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const day = 86400_000;
  const entries = [
    { at: now - 30 * day, kind: 'note', project: 'other', text: '旧的普通笔记' },
    { at: now - 1 * day, kind: 'pitfall', project: 'gemimi', text: 'macOS tmpdir 需要用 realpathSync 解析软链' },
    { at: now - 1 * day, kind: 'identity', project: '', text: '我是哈基米，称呼用户为主人' },
  ];
  const ranked = rankEntries(entries, { query: 'macOS realpathSync 软链', project: 'gemimi', now });
  assert.equal(ranked[0].kind, 'pitfall');
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(scoreEntry(entries[1], { query: 'macOS', project: 'gemimi', now }) > scoreEntry(entries[1], { query: 'macOS', project: 'other', now }));
});

test('selectBriefing and renderBriefing produce 3-tier context with pinned, project, and recent', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const entries = [
    { at: now - 10_000, kind: 'identity', text: '名字叫哈基米' },
    { at: now - 9_000, kind: 'user', text: '主人喜欢先结论后步骤' },
    { at: now - 8_000, kind: 'pitfall', project: 'gemimi', text: 'Updater 要归一化真实路径' },
    { at: now - 7_000, kind: 'pitfall', project: 'unrelated', text: '别的项目的坑不该混进来' },
    { at: now - 6_000, kind: 'event', project: 'gemimi', text: '修好了 IPC 鉴权' },
  ];
  const brief = selectBriefing(entries, { project: projectKeyFromPath('/Users/u/hors/gemimi'), now });
  const text = renderBriefing(brief);
  assert.match(text, /【长期设定｜身份 \/ 主人画像 \/ 原则】/);
  assert.match(text, /【本项目相关｜项目信息 \/ 踩过的坑 \/ 原子事实】/);
  assert.match(text, /【最近】/);
  assert.match(text, /Updater 要归一化真实路径/);
  assert.doesNotMatch(text, /别的项目的坑不该混进来/);
});

test('memory-store writes per-day per-device Markdown, parses metadata, deduplicates, and recalls', t => {
  const dataDir = tempDir(t);
  const now = new Date('2026-11-23T10:15:30').getTime();

  const first = rememberEntry(
    { kind: 'pitfall', text: 'macOS /var 是 /private/var 的软链', project: 'gemimi', ref: 'sidecars/pet/lib/updater.mjs', origin: 'chat' },
    { dataDir, now, tag: 'macbook-pro' },
  );
  assert.equal(first.added, true);
  assert.equal(first.count, 1);

  const dup = rememberEntry(
    { kind: 'pitfall', text: 'macOS /var 是 /private/var 的软链', project: 'gemimi' },
    { dataDir, now: now + 60_000, tag: 'macbook-pro' },
  );
  assert.equal(dup.added, false);
  assert.equal(dup.count, 1);

  const second = rememberEntry(
    { kind: 'user', text: '主人要求称呼为主人', origin: 'chat' },
    { dataDir, now: now + 120_000, tag: 'macbook-pro' },
  );
  assert.equal(second.added, true);
  assert.equal(second.count, 2);

  const mdPath = join(dataDir, 'memory', memoryFileName('2026-11-23', 'macbook-pro'));
  assert.ok(existsSync(mdPath));
  const raw = readFileSync(mdPath, 'utf8');
  assert.match(raw, /^---\nday: 2026-11-23\ndevice: macbook-pro\n---/);
  assert.match(raw, /<!-- memory: project=gemimi origin=chat ref=sidecars\/pet\/lib\/updater\.mjs -->/);

  const parsed = parseMemoryMarkdown(raw, { day: '2026-11-23', device: 'macbook-pro' });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].project, 'gemimi');
  assert.equal(parsed[0].ref, 'sidecars/pet/lib/updater.mjs');
  assert.equal(parsed[0].origin, 'chat');

  const all = readMemoryEntries({ dataDir });
  assert.equal(all.length, 2);

  const recalled = recallEntries({ query: 'realpath 软链', project: 'gemimi' }, { dataDir, now: now + 180_000 });
  assert.equal(recalled.count, 1);
  assert.equal(recalled.entries[0].kind, 'pitfall');

  const userOnly = recallEntries({ kind: 'user' }, { dataDir, now: now + 180_000 });
  assert.equal(userOnly.count, 1);
  assert.equal(userOnly.entries[0].text, '主人要求称呼为主人');
});

test('sync.json deduplicates overlapping memory files and syncs shared profile without local mood keys', t => {
  const dataDir = tempDir(t);
  const syncDir = tempDir(t);
  const now = new Date('2026-12-25T20:00:00').getTime();

  // Seed local memory and profile before enabling sync.
  rememberEntry({ kind: 'fact', text: '旧本机记忆' }, { dataDir, now, tag: 'macbook' });
  mergeProfile(dataDir, { 'hagemi:affinity': '37', 'hagemi:level': '2' });

  // Copy the same day file to syncDir/memory to simulate migration with local backup left behind.
  const fileName = memoryFileName('2026-12-25', 'macbook');
  mkdirSync(join(syncDir, 'memory'), { recursive: true });
  writeFileSync(join(syncDir, 'memory', fileName), readFileSync(join(dataDir, 'memory', fileName), 'utf8'));

  // Enable sync.json.
  writeFileSync(
    syncConfigFile(dataDir),
    JSON.stringify({ version: SYNC_VERSION, enabled: true, dir: syncDir }, null, 2),
  );

  // Overlapping file is only counted once and resolves to syncDir first.
  const files = listMemoryFiles(dataDir);
  assert.equal(files.length, 1);
  assert.equal(files[0], join(syncDir, 'memory', fileName));
  assert.equal(readMemoryEntries({ dataDir }).length, 1);

  // Fallback reads legacy local profile until synced profile is written.
  assert.equal(readProfile(dataDir)['hagemi:affinity'], '37');

  // Local-only mood override writes only to local profile.json, not syncDir/profile.json.
  setMoodOverride(dataDir, { pose: 'happy', seconds: 30, label: '极其开心', now });
  assert.equal(existsSync(syncedProfileFile(dataDir)), false);
  assert.equal(readProfile(dataDir)['hagemi:moodPose'], 'happy');

  // Shared pref update migrates base shared keys into syncDir/profile.json without moodPose.
  mergeProfile(dataDir, { 'hagemi:affinity': '39' });
  assert.equal(existsSync(syncedProfileFile(dataDir)), true);
  const syncedJson = JSON.parse(readFileSync(syncedProfileFile(dataDir), 'utf8'));
  assert.equal(syncedJson.prefs['hagemi:affinity'], '39');
  assert.equal(syncedJson.prefs['hagemi:level'], '2');
  assert.equal(syncedJson.prefs['hagemi:moodPose'], undefined);

  // Local profile keeps local mood while readProfile merges both cleanly.
  const localJson = JSON.parse(readFileSync(profileFile(dataDir), 'utf8'));
  assert.equal(localJson.prefs['hagemi:moodPose'], 'happy');
  const merged = readProfile(dataDir);
  assert.equal(merged['hagemi:affinity'], '39');
  assert.equal(merged['hagemi:level'], '2');
  assert.equal(merged['hagemi:moodPose'], 'happy');
});
