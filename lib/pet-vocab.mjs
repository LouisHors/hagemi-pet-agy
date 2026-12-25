// Shared vocabulary and validation helpers for Hagemi desktop pet moods, states, gestures, and bursts.
import { fullWidthPunctuation } from '../sidecars/pet/lib/persona.mjs';

export const MOOD_TO_STATE = Object.freeze({
  happy: 'happy',
  smug: 'proud',
  proud: 'proud',
  love: 'petted',
  excited: 'gift',
  surprised: 'surprised',
  worried: 'oops',
  sad: 'tired',
  angry: 'puffed',
  sleepy: 'yawn',
  thinking: 'thinking',
  embarrassed: 'coaxed',
  wink: 'proud',
  shocked: 'oops',
});

export const VALID_MOODS = Object.freeze(Object.keys(MOOD_TO_STATE));

export const VALID_STATES = Object.freeze([
  'happy',
  'proud',
  'oops',
  'petted',
  'coaxed',
  'puffed',
  'annoyed',
  'redhot',
  'sulk',
  'tired',
  'surprised',
  'thinking',
  'gift',
  'hum',
  'float',
  'yawn',
  'stretch',
  'forgiven',
  'listening',
  'idle',
]);

export const VALID_GESTURES = Object.freeze([
  'hop',
  'bounce',
  'spin',
  'shiver',
  'nod',
  'shake',
  'earFlick',
  'earFlickL',
  'tailSwish',
  'lookAround',
  'gasp',
  'recoil',
  'squish',
  'pop',
  'drift',
  'flop',
]);

export const VALID_BURSTS = Object.freeze([
  'sparkles',
  'hearts',
  'confetti',
  'notes',
  'fish',
  'sweat',
  'dust',
]);

export function resolvePetState({ mood, state, pose } = {}) {
  const candidate = String(state || pose || mood || '').trim();
  if (candidate === '') return '';
  const lower = candidate.toLowerCase();
  if (Object.hasOwn(MOOD_TO_STATE, lower)) return MOOD_TO_STATE[lower];
  if (VALID_STATES.includes(lower)) return lower;
  return '';
}

export function normalizeGesture(value) {
  if (value === undefined || value === null || value === '') return '';
  const raw = String(value).trim();
  return VALID_GESTURES.find(g => g.toLowerCase() === raw.toLowerCase()) || null;
}

export function normalizeBurst(value) {
  if (value === undefined || value === null || value === '') return '';
  const raw = String(value).trim().toLowerCase();
  return VALID_BURSTS.includes(raw) ? raw : null;
}

export function normalizeMoodName(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim().toLowerCase();
  return Object.hasOwn(MOOD_TO_STATE, raw) ? raw : undefined;
}

export function sanitizeBubbleText(raw, cap = 120) {
  let line = String(raw ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/[*_`#]/g, '')
    .trim();
  line = line.replace(/\s*[—–]+\s*$/, '').replace(/\s*[—–]+\s*/g, /[\u3400-\u9fff]/.test(line) ? '，' : ', ');
  if (/[\u3400-\u9fff]/.test(line)) line = fullWidthPunctuation(line);
  const chars = Array.from(line);
  if (chars.length > cap) line = `${chars.slice(0, cap).join('')}…`;
  return line;
}
