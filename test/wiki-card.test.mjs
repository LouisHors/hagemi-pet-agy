import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readWikiCards, resolveWikiRoot, wikiCardBlock } from '../lib/wiki-card.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-wiki-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('readWikiCards and wikiCardBlock scan multi-file dirs and single-file projects read-only', t => {
  const wiki = tempDir(t);
  const projects = join(wiki, 'wiki', 'projects');
  mkdirSync(join(projects, 'hagemi-pet-agy'), { recursive: true });
  writeFileSync(
    join(projects, 'hagemi-pet-agy', 'overview.md'),
    '---\nupdated: 2026-11-23\n---\n\n# 哈基米桌宠总览\n',
  );
  writeFileSync(
    join(projects, 'hagemi-pet-agy', 'memory.md'),
    '---\nupdated: 2026-11-22\n---\n\n# 记忆分层设计\n',
  );
  writeFileSync(
    join(projects, 'registry.md'),
    '---\ndate: 2026-11-20\n---\n\n# 服务注册表\n',
  );

  const result = readWikiCards({ root: wiki, force: true });
  assert.equal(result.ok, true);
  assert.equal(result.cards.length, 2);
  assert.equal(result.cards[0].slug, 'hagemi-pet-agy');
  assert.equal(result.cards[0].pages, 2);
  assert.equal(result.cards[1].slug, 'registry');
  assert.equal(result.cards[1].pages, 1);

  const block = wikiCardBlock({ root: wiki, projectKey: 'hagemi-pet-agy', force: true });
  assert.equal(block.ok, true);
  assert.match(block.lines[0], /^- 本项目：hagemi-pet-agy：2 页 · 最近 2026-11-23/);
  assert.match(block.lines[1], /^- 其它：registry\(1\)/);
});

test('wikiCardBlock degrades gracefully when wiki directory is missing', t => {
  const missing = join(tempDir(t), 'does-not-exist');
  const block = wikiCardBlock({ root: missing, projectKey: 'gemimi', force: true });
  assert.equal(block.ok, false);
  assert.deepEqual(block.lines, []);
});

test('resolveWikiRoot expands both POSIX ~/ and Windows ~\\ prefixes', t => {
  const home = tempDir(t);
  const expected = join(home, 'hors', 'my-code-wiki');
  mkdirSync(expected, { recursive: true });
  assert.equal(resolveWikiRoot('~/hors/my-code-wiki', home).ok, true);
  assert.equal(resolveWikiRoot('~/hors/my-code-wiki', home).root, expected);
  assert.equal(resolveWikiRoot('~\\hors\\my-code-wiki', home).ok, true);
  assert.equal(resolveWikiRoot('~\\hors\\my-code-wiki', home).root, expected);
});
