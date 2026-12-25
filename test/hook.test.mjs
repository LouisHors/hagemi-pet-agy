import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleHookPayload } from '../hooks/inject-memory.mjs';
import { rememberEntry } from '../lib/memory-store.mjs';
import { readProfile, recordInteraction, setMoodOverride } from '../lib/profile-store.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-hook-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('SessionStart injects full briefing, PreInvocation deduplicates and emits interaction deltas', t => {
  const dataDir = tempDir(t);
  const now = Date.parse('2026-11-23T15:00:00Z');
  rememberEntry({ kind: 'identity', text: '我是哈基米，星光猫耳娘' }, { dataDir, now });
  rememberEntry({ kind: 'pitfall', project: 'gemimi', text: '不要读写 ~/.dsh' }, { dataDir, now });

  const start = handleHookPayload(
    { hookEventName: 'SessionStart', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now },
  );
  const startMsg = start.injectSteps?.[0]?.systemMessage?.systemMessage;
  assert.match(startMsg, /我是哈基米，星光猫耳娘/);
  assert.match(startMsg, /不要读写 ~\/\.dsh/);

  const unchanged = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 5_000 },
  );
  assert.deepEqual(unchanged, {});

  recordInteraction(dataDir, { kind: 'pet', state: 'petted', at: now + 10_000 });
  const profile = readProfile(dataDir);
  assert.equal(profile['hagemi:affinity'], '2');

  const delta = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 12_000 },
  );
  const deltaMsg = delta.injectSteps?.[0]?.systemMessage?.systemMessage;
  assert.match(deltaMsg, /【桌宠动态】/);
  assert.match(deltaMsg, /主人摸了摸你的头/);

  const afterDelta = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 15_000 },
  );
  assert.deepEqual(afterDelta, {});

  rememberEntry({ kind: 'fact', project: 'gemimi', text: 'IPC 走本地 127.0.0.1 Bearer Token' }, { dataDir, now: now + 20_000 });
  const refreshed = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 22_000 },
  );
  assert.match(refreshed.injectSteps?.[0]?.systemMessage?.systemMessage, /IPC 走本地 127\.0\.0\.1 Bearer Token/);

  setMoodOverride(dataDir, { pose: 'proud', seconds: 30, label: '得意', now: now + 25_000 });
  const moodRefresh = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 26_000 },
  );
  assert.match(moodRefresh.injectSteps?.[0]?.systemMessage?.systemMessage, /proud（得意）/);

  const moodTick = handleHookPayload(
    { hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: '/Users/u/hors/gemimi' },
    { dataDir, now: now + 31_000 },
  );
  assert.deepEqual(moodTick, {});
});

test('hook CLI reads stdin JSON, isolates HAGEMI_DATA_DIR, and degrades safely on malformed stdin', t => {
  const dataDir = tempDir(t);
  const env = { ...process.env, HAGEMI_DATA_DIR: dataDir };
  const out = execFileSync(process.execPath, [join(ROOT, 'hooks', 'inject-memory.mjs')], {
    input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'cli-1', cwd: ROOT }),
    env,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out);
  assert.ok(Array.isArray(parsed.injectSteps));
  assert.match(parsed.injectSteps[0].systemMessage.systemMessage, /哈基米/);

  const badOut = execFileSync(process.execPath, [join(ROOT, 'hooks', 'inject-memory.mjs')], {
    input: '{broken-json',
    env,
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(badOut), {});
});
