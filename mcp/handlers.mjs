// MCP tool definitions and JSON-RPC request handlers for Hagemi Pet.
import { homedir } from 'node:os';
import { callSidecarIpc } from '../lib/ipc-client.mjs';
import { countLayers, MEMORY_LAYER_NAMES, normalizeProjectKey } from '../lib/memory.mjs';
import { MEMORY_ORIGINS, MEMORY_SCAN_LIMIT, readMemoryEntries, recallEntries, rememberEntry } from '../lib/memory-store.mjs';
import { companionDataDir } from '../lib/paths.mjs';
import {
  normalizeBurst,
  normalizeGesture,
  normalizeMoodName,
  resolvePetState,
  sanitizeBubbleText,
  VALID_BURSTS,
  VALID_GESTURES,
  VALID_MOODS,
  VALID_STATES,
} from '../lib/pet-vocab.mjs';
import {
  activeMoodOverride,
  clearMoodOverride,
  mergeProfile,
  readInteractions,
  readProfile,
  SAFE_PREF_NAMES,
  safeProfile,
  setMoodOverride,
} from '../lib/profile-store.mjs';

export { VALID_BURSTS, VALID_GESTURES, VALID_MOODS, VALID_STATES };

export const PROTOCOL_VERSION = '2024-11-05';

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'hagemi_status',
    description: '读取哈基米的独立档案（名字、称呼、等级、羁绊、心情）、记忆分层统计、最近 5 条记忆、最近桌宠互动以及桌面宠物的实时连接状态。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'hagemi_remember',
    description: '把一条值得记住的事写进哈基米的独立分层记忆（identity/user/principle 为长期设定，project/pitfall/fact 为项目工作记忆，topic 为进行中话题，event/note/idea/todo/diary 为记录）。同一天同层同项目同内容自动去重。',
    inputSchema: {
      type: 'object',
      required: ['kind', 'text'],
      properties: {
        kind: {
          type: 'string',
          enum: [...MEMORY_LAYER_NAMES],
          description: '记忆分层名：identity / user / principle / project / pitfall / fact / topic / event / note / idea / todo / diary。',
        },
        text: {
          type: 'string',
          description: '要记住的简短内容，尽量一条只讲一件事。',
        },
        project: {
          type: 'string',
          description: '可选，项目 key（如 hagemi-pet-agy），与特定仓库相关时填写。',
        },
        ref: {
          type: 'string',
          description: '可选，出处指针（如文件路径或 wiki 页面相对路径）。',
        },
        origin: {
          type: 'string',
          enum: [...MEMORY_ORIGINS],
          description: '可选，记忆来源：chat / wiki / pet / dream / session。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hagemi_recall',
    description: '从哈基米的独立记忆库里按关键词（中文 bigram + 拉丁词命中率 × 时间衰减 × 层权重 × 项目加成）或分层、项目过滤翻找记忆。',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '检索关键词（可留空，只按分层/项目与新旧排序）。',
        },
        kind: {
          type: 'string',
          enum: [...MEMORY_LAYER_NAMES],
          description: '可选，只检索某一分层。',
        },
        project: {
          type: 'string',
          description: '可选，只检索指定项目 key 的记忆。',
        },
        limit: {
          type: 'integer',
          description: '最多返回条数，默认 10，范围 1-40。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hagemi_prefs',
    description: '读取或修改哈基米的独立档案设定（selfName/userTitle/title/mood/affinity/level/wikiRoot 等 hagemi:* 键）。不传 key 读全部；传 key 不传 value 读单项；同时传 key 和 value 写入。',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          enum: [...SAFE_PREF_NAMES],
          description: '设定键名；留空返回全部。',
        },
        value: {
          type: 'string',
          description: '要写入的新值；只有与 key 同时提供时才写入。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hagemi_mood',
    description: '让桌面窗口里的星光猫耳娘实时切换情绪姿态与小动作（仅支持已有 WebGL 状态：happy/proud/oops/petted/coaxed/puffed/annoyed/redhot/sulk/tired/surprised/thinking/gift/hum/float/yawn/stretch/forgiven/listening/idle，或常见情绪名如 smug/love/excited/worried/sad/angry/sleepy/embarrassed/wink）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['set', 'list', 'clear'],
          description: '默认 set；list 查看全部可用情绪/状态/动作/粒子词表；clear 清除当前临时情绪。',
        },
        mood: {
          type: 'string',
          description: '情绪名称（如 happy, smug, love, excited, worried, sad, angry, embarrassed, thinking）。',
        },
        state: {
          type: 'string',
          description: '直接指定桌宠状态名（优先级高于 mood，如 petted, proud, coaxed, puffed, gift）。',
        },
        seconds: {
          type: 'integer',
          description: '持续秒数，默认 12，范围 1-600。',
        },
        gesture: {
          type: 'string',
          enum: [...VALID_GESTURES],
          description: '可选附加动作，如 hop, bounce, spin, nod, earFlick, tailSwish, gasp。',
        },
        burst: {
          type: 'string',
          enum: [...VALID_BURSTS],
          description: '可选粒子特效，如 sparkles, hearts, confetti, notes, fish, sweat。',
        },
        label: {
          type: 'string',
          description: '可选心情标签（如「极其得意」），会记入档案。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hagemi_say',
    description: '让桌面窗口里的星光猫耳娘在气泡里说出一句简短的话（自动清理破折号并规范中文标点），可选附带表情情绪。',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          description: '要让桌面猫娘气泡显示的一句话。',
        },
        mood: {
          type: 'string',
          enum: [...VALID_MOODS],
          description: '可选说话时的情绪表情。',
        },
        seconds: {
          type: 'integer',
          description: '气泡停留秒数（可选，1-30）。',
        },
        force: {
          type: 'boolean',
          description: '是否绕过静音开关强制显示（默认 true）。',
        },
      },
      additionalProperties: false,
    },
  },
]);

function toolOk(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

function toolError(text, structuredContent = {}) {
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

export function createMcpHandler({
  dataDir = companionDataDir(),
  callIpc = callSidecarIpc,
  now = () => Date.now(),
  home = homedir(),
} = {}) {
  const getNow = typeof now === 'function' ? now : () => Number(now) || Date.now();

  async function callTool(name, rawArgs = {}) {
    const args = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const ts = getNow();

    switch (name) {
      case 'hagemi_status': {
        const profile = readProfile(dataDir);
        const entries = readMemoryEntries({ dataDir, limit: MEMORY_SCAN_LIMIT });
        const recent = entries.slice(-5).map(entry => ({
          at: entry.at,
          day: entry.day,
          kind: entry.kind,
          project: entry.project || '',
          ref: entry.ref || '',
          text: entry.text,
        }));
        const interactions = readInteractions(dataDir);
        const moodOverride = activeMoodOverride(profile, ts);
        const ipc = await callIpc(dataDir, { method: 'GET', path: '/status' });
        const result = {
          selfName: profile['hagemi:selfName'] || '哈基米',
          userTitle: profile['hagemi:userTitle'] || '主人',
          title: profile['hagemi:title'] || '星光猫耳娘',
          level: profile['hagemi:level'] || '1',
          affinity: profile['hagemi:affinity'] || '0',
          mood: profile['hagemi:mood'] || '元气',
          moodOverride,
          memoryCounts: countLayers(entries),
          totalMemories: entries.length,
          recentMemories: recent,
          recentInteractions: interactions.events.slice(-5),
          ipcOnline: ipc.ok,
          sidecar: ipc.ok ? ipc.data : null,
          home,
        };
        const renderer = ipc.ok ? ipc.data?.renderer : null;
        const rendererText = renderer
          ? `，窗口：${renderer.mode || 'cdp'}（${renderer.state || 'unknown'}${renderer.windows ? ` · ${renderer.windows} 窗` : ''}${renderer.message ? ` · ${renderer.message}` : ''}）`
          : '';
        const summary = `哈基米档案：${result.selfName}（${result.title}），称呼「${result.userTitle}」，等级 ${result.level}，羁绊 ${result.affinity}，记忆共 ${result.totalMemories} 条，桌宠 IPC ${result.ipcOnline ? '在线' : '离线'}${rendererText}。`;
        return toolOk(summary, result);
      }

      case 'hagemi_remember': {
        try {
          const result = rememberEntry(args, { dataDir, now: ts });
          const msg = result.added
            ? `已写入哈基米独立记忆（${result.entry.kind}${result.entry.project ? ` @${result.entry.project}` : ''}，累计 ${result.count} 条）。`
            : `这条今天在同分层/项目下已经记过了（累计 ${result.count} 条）。`;
          return toolOk(msg, result);
        } catch (error) {
          return toolError(error?.message || '写入记忆失败');
        }
      }

      case 'hagemi_recall': {
        if (typeof args.project === 'string' && args.project.trim() !== '' && normalizeProjectKey(args.project) === '') {
          return toolError(`无效的项目 key：${args.project}`);
        }
        const result = recallEntries(args, { dataDir, now: ts });
        return toolOk(`找到 ${result.count} 条哈基米记忆（按相关度排序）。`, result);
      }

      case 'hagemi_prefs': {
        const key = typeof args.key === 'string' ? args.key.trim() : '';
        const hasValue = typeof args.value === 'string';
        const current = readProfile(dataDir);
        if (key === '') {
          const prefs = safeProfile(current);
          return toolOk(`当前独立档案共 ${Object.keys(prefs).length} 项。`, { prefs });
        }
        if (!SAFE_PREF_NAMES.includes(key)) {
          return toolError(`不支持读取或修改 ${key}`);
        }
        if (!hasValue) {
          return toolOk(`${key} = ${current[key] ?? ''}`, { key, value: current[key] ?? '', prefs: safeProfile(current) });
        }
        const value = args.value.slice(0, 2000);
        const updated = mergeProfile(dataDir, { [key]: value });
        return toolOk(`已更新 ${key} = ${value}`, { key, value, prefs: safeProfile(updated.prefs) });
      }

      case 'hagemi_mood': {
        const action = args.action === 'list' || args.action === 'clear' ? args.action : 'set';
        if (action === 'list') {
          const payload = {
            action: 'list',
            moods: [...VALID_MOODS],
            states: [...VALID_STATES],
            gestures: [...VALID_GESTURES],
            bursts: [...VALID_BURSTS],
          };
          return toolOk(
            `可用情绪 ${VALID_MOODS.length} 个、状态 ${VALID_STATES.length} 个、动作 ${VALID_GESTURES.length} 个、粒子 ${VALID_BURSTS.length} 种。`,
            payload,
          );
        }
        if (action === 'clear') {
          clearMoodOverride(dataDir);
          const ipc = await callIpc(dataDir, { method: 'POST', path: '/mood', body: { clear: true } });
          return toolOk(
            `已清除临时情绪立绘${ipc.ok ? '（桌宠已同步恢复）' : '（当前桌宠离线，档案已清除）'}。`,
            { action: 'clear', ipcOnline: ipc.ok },
          );
        }

        const state = resolvePetState({ mood: args.mood, state: args.state });
        if (state === '') {
          return toolError('请提供有效的 mood 或 state，可用 action=list 查看全部可用词表。');
        }
        const gesture = normalizeGesture(args.gesture);
        if (gesture === null) return toolError(`无效的 gesture：${args.gesture}`);
        const burst = normalizeBurst(args.burst);
        if (burst === null) return toolError(`无效的 burst：${args.burst}`);

        const saved = setMoodOverride(dataDir, {
          pose: state,
          seconds: args.seconds ?? 12,
          label: args.label ?? '',
          now: ts,
        });
        const body = { state, seconds: saved.seconds, label: saved.label };
        if (gesture) body.gesture = gesture;
        if (burst) body.burst = burst;

        const ipc = await callIpc(dataDir, { method: 'POST', path: '/mood', body });
        const statusText = ipc.ok ? '桌宠已实时切换姿态' : '已写入档案（桌宠当前离线）';
        return toolOk(
          `${statusText}：${state}${saved.label ? `（${saved.label}）` : ''}，持续 ${saved.seconds} 秒。`,
          { action: 'set', ...saved, gesture, burst, ipcOnline: ipc.ok },
        );
      }

      case 'hagemi_say': {
        const text = sanitizeBubbleText(args.text);
        if (text === '') return toolError('text 不能为空');
        const mood = normalizeMoodName(args.mood);
        if (mood === undefined) return toolError(`无效的 mood：${args.mood}`);
        const rawSec = args.seconds;
        const seconds = rawSec === undefined ? undefined : Math.min(30, Math.max(1, Math.round(Number(rawSec) || 6)));
        const force = args.force !== false;
        const body = { text, force };
        if (mood !== null) body.mood = mood;
        if (seconds !== undefined) body.seconds = seconds;
        const ipc = await callIpc(dataDir, { method: 'POST', path: '/say', body });
        const summary = ipc.ok
          ? `桌面猫娘已开口：「${text}」`
          : `桌宠当前未在线（${ipc.error || 'offline'}），未能现场弹气泡：「${text}」`;
        return toolOk(summary, { text, mood, seconds, force, ipcOnline: ipc.ok, ipcError: ipc.ok ? null : ipc.error });
      }

      default:
        return null;
    }
  }

  return async function handleMessage(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const hasId = Object.hasOwn(message, 'id') && message.id !== undefined;
    const id = hasId ? message.id : null;
    const method = message.method;

    if (typeof method !== 'string') {
      return hasId ? { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } } : null;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    if (!hasId) return null;

    if (method === 'initialize') {
      const requestedVersion = typeof message.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'hagemi-pet', version: '0.2.0' },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    }

    if (method === 'tools/call') {
      const toolName = message.params?.name;
      const toolArgs = message.params?.arguments;
      const result = await callTool(toolName, toolArgs);
      if (result === null) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${String(toolName)}` },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result,
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };
}
