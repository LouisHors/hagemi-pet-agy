// Antigravity SessionStart / PreInvocation hook for Hagemi's independent layered memory.
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMemoryBriefing } from '../lib/briefing.mjs';
import { companionDataDir, hookStateFile } from '../lib/paths.mjs';

const MAX_CONVERSATIONS = 64;

function readHookState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeHookState(file, state) {
  const entries = Object.entries(state)
    .filter(([, value]) => value !== null && typeof value === 'object')
    .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
    .slice(0, MAX_CONVERSATIONS);
  const pruned = Object.fromEntries(entries);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(pruned, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function injectResponse(text) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: text,
        },
      },
    ],
  };
}

export function handleHookPayload(
  payload,
  { dataDir = companionDataDir(), now = Date.now(), home = homedir() } = {},
) {
  const input = payload !== null && typeof payload === 'object' ? payload : {};
  const eventName = String(input.hookEventName || '');
  const conversationId = typeof input.conversationId === 'string' && input.conversationId.trim() !== ''
    ? input.conversationId.trim()
    : 'default';

  const stateFile = hookStateFile(dataDir);
  const state = readHookState(stateFile);
  const prev = state[conversationId] || null;

  const briefing = buildMemoryBriefing({
    dataDir,
    cwd: typeof input.cwd === 'string' ? input.cwd : '',
    workspacePaths: Array.isArray(input.workspacePaths) ? input.workspacePaths : [],
    now,
    sinceSeq: prev?.seq || 0,
    home,
  });

  if (eventName === 'SessionStart' || prev === null) {
    state[conversationId] = { hash: briefing.hash, seq: briefing.latestSeq, updatedAt: now };
    writeHookState(stateFile, state);
    return injectResponse(briefing.fullText);
  }

  if (briefing.hash !== prev.hash) {
    state[conversationId] = { hash: briefing.hash, seq: briefing.latestSeq, updatedAt: now };
    writeHookState(stateFile, state);
    return injectResponse(briefing.fullText);
  }

  if (briefing.deltaText !== '' && briefing.latestSeq > (prev.seq || 0)) {
    state[conversationId] = { hash: prev.hash, seq: briefing.latestSeq, updatedAt: now };
    writeHookState(stateFile, state);
    return injectResponse(briefing.deltaText);
  }

  return {};
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    const entry = realpathSync(process.argv[1]);
    return process.platform === 'win32'
      ? self.toLowerCase() === entry.toLowerCase()
      : self === entry;
  } catch {
    return false;
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

if (isMainEntry()) {
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const result = handleHookPayload(payload);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    process.stdout.write('{}\n');
  }
}
