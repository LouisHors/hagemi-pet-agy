#!/usr/bin/env node
// Cross-platform multi-machine sync helper for Hagemi's independent memory, profile & pet settings.
// Usage:
//   node tools/sync.mjs link <sync-dir>   Link sync.json to <sync-dir> and migrate existing data safely
//   node tools/sync.mjs status            Show current companion paths, sync status, and counts
//   node tools/sync.mjs sync              Git pull --rebase, commit changes, and push in <sync-dir>
//   node tools/sync.mjs unlink            Disable sync.json (keeps local and remote files untouched)
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deviceTag, listMemoryFiles, readMemoryEntries } from '../lib/memory-store.mjs';
import { companionDataDir, profileFile, readSyncConfig, SYNC_VERSION, syncConfigFile } from '../lib/paths.mjs';
import { LOCAL_ONLY_PREF_NAMES, readProfile } from '../lib/profile-store.mjs';

const LOCAL_ONLY_SET = new Set(LOCAL_ONLY_PREF_NAMES);

function sidecarSettingsFile({ env = process.env, home = homedir() } = {}) {
  const geminiDir = env.ANTIGRAVITY_GEMINI_DIR || join(home, '.gemini');
  const appDataDir = resolve(geminiDir, env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
  return join(appDataDir, 'sidecar_data', 'hagemi-pet-agy', 'pet', 'data', 'settings.json');
}

function atomicWriteJson(file, payload) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function stripPosition(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const copy = { ...settings };
  delete copy.position;
  return copy;
}

function runGit(dir, args, { capture = false } = {}) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    windowsHide: true,
  });
}

function linkSyncDir(rawDir, dataDir = companionDataDir()) {
  if (!rawDir || !rawDir.trim()) {
    console.error('Usage: node tools/sync.mjs link <directory>');
    process.exit(1);
  }
  const targetDir = resolve(rawDir.trim());
  const targetMemoryDir = join(targetDir, 'memory');
  mkdirSync(targetMemoryDir, { recursive: true });

  // 1. Copy local memory markdown files into sync dir if not already present.
  const localMemDir = join(dataDir, 'memory');
  let copiedMemory = 0;
  if (existsSync(localMemDir)) {
    for (const name of readdirSync(localMemDir)) {
      if (name.startsWith('.') || !name.endsWith('.md')) continue;
      const src = join(localMemDir, name);
      const dst = join(targetMemoryDir, name);
      if (!existsSync(dst)) {
        copyFileSync(src, dst);
        copiedMemory += 1;
      }
    }
  }

  // 2. Seed synced profile.json from local profile.json if target does not exist yet (excluding local-only mood keys).
  const targetProfile = join(targetDir, 'profile.json');
  let seededProfile = false;
  if (!existsSync(targetProfile)) {
    const localRaw = readJsonSafe(profileFile(dataDir));
    const prefs = localRaw?.prefs && typeof localRaw.prefs === 'object' ? localRaw.prefs : localRaw;
    if (prefs && typeof prefs === 'object') {
      const shared = {};
      for (const [key, value] of Object.entries(prefs)) {
        if (!LOCAL_ONLY_SET.has(key) && typeof value === 'string') shared[key] = value;
      }
      if (Object.keys(shared).length > 0) {
        atomicWriteJson(targetProfile, { savedAt: new Date().toISOString(), prefs: shared });
        seededProfile = true;
      }
    }
  }

  // 3. Exchange portable pet settings.json (without per-screen window coordinates).
  const localSettings = sidecarSettingsFile();
  const targetSettings = join(targetDir, 'settings.json');
  let settingsNote = 'unchanged';
  if (existsSync(targetSettings) && !existsSync(localSettings)) {
    const parsed = stripPosition(readJsonSafe(targetSettings));
    if (parsed) {
      atomicWriteJson(localSettings, parsed);
      settingsNote = 'imported from sync dir';
    }
  } else if (!existsSync(targetSettings) && existsSync(localSettings)) {
    const parsed = stripPosition(readJsonSafe(localSettings));
    if (parsed) {
      atomicWriteJson(targetSettings, parsed);
      settingsNote = 'exported to sync dir';
    }
  }

  // 4. Write sync.json.
  atomicWriteJson(syncConfigFile(dataDir), {
    version: SYNC_VERSION,
    enabled: true,
    dir: targetDir,
  });

  const tag = deviceTag(dataDir);
  const total = readMemoryEntries({ dataDir }).length;
  console.log(`Linked Hagemi sync dir: ${targetDir}`);
  console.log(`Device tag: ${tag} | Copied memory files: ${copiedMemory} | Seeded profile: ${seededProfile ? 'yes' : 'no'} | Pet settings: ${settingsNote}`);
  console.log(`Total accessible memories: ${total}`);
}

function unlinkSyncDir(dataDir = companionDataDir()) {
  const file = syncConfigFile(dataDir);
  if (existsSync(file)) {
    rmSync(file, { force: true });
    console.log(`Removed ${file}. Hagemi now uses local-only storage at ${dataDir}.`);
  } else {
    console.log('Sync is already disabled.');
  }
}

function showStatus(dataDir = companionDataDir()) {
  const sync = readSyncConfig(dataDir);
  const tag = deviceTag(dataDir);
  const profile = readProfile(dataDir);
  const files = listMemoryFiles(dataDir);
  const entries = readMemoryEntries({ dataDir });
  console.log(`Data dir:     ${dataDir}`);
  console.log(`Device tag:   ${tag}`);
  console.log(`Sync enabled: ${sync ? `yes -> ${sync.dir}` : 'no (local only)'}`);
  console.log(`Profile:      ${profile['hagemi:selfName']} | Lv.${profile['hagemi:level']} | Affinity ${profile['hagemi:affinity']} | Wiki ${profile['hagemi:wikiRoot']}`);
  console.log(`Memories:     ${entries.length} entries across ${files.length} files`);
}

function gitSync(dataDir = companionDataDir()) {
  const sync = readSyncConfig(dataDir);
  if (!sync) {
    console.error('Sync is not configured. Run: node tools/sync.mjs link <git-sync-dir>');
    process.exit(1);
  }
  if (!existsSync(join(sync.dir, '.git'))) {
    console.error(`${sync.dir} is not a git repository.`);
    process.exit(1);
  }
  const tag = deviceTag(dataDir);

  // Pull remote updates first if an upstream tracking branch exists.
  let hasUpstream = false;
  try {
    runGit(sync.dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { capture: true });
    hasUpstream = true;
  } catch {
    hasUpstream = false;
  }

  if (hasUpstream) {
    runGit(sync.dir, ['pull', '--rebase', '--autostash']);
  }

  const dirty = runGit(sync.dir, ['status', '--porcelain'], { capture: true }).trim();
  if (dirty !== '') {
    runGit(sync.dir, ['add', '-A']);
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
    runGit(sync.dir, ['commit', '-m', `sync(${tag}): ${stamp} UTC`]);
  }

  if (hasUpstream) {
    runGit(sync.dir, ['push']);
  }
  console.log(`Hagemi sync complete (${tag} -> ${sync.dir}).`);
}

const [command = 'status', arg] = process.argv.slice(2);
switch (command) {
  case 'link':
    linkSyncDir(arg);
    break;
  case 'unlink':
    unlinkSyncDir();
    break;
  case 'status':
    showStatus();
    break;
  case 'sync':
    gitSync();
    break;
  default:
    console.error(`Unknown command: ${command}\nUsage: node tools/sync.mjs <link|status|sync|unlink> [dir]`);
    process.exit(1);
}
