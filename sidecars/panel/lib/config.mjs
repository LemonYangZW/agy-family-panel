// 路径与设置：默认值、校验与归一化。
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PERIODS = ['today', '7d', 'cycle'];

export function clientConfigPath(home = homedir()) {
  return join(home, '.config', 'agy-family', 'client.json');
}

// 持久数据目录：开发时可用 AGY_PANEL_DATA_DIR 覆盖；
// 在 Antigravity 中由宿主通过 ANTIGRAVITY_EXECUTABLE_DATA_DIR 提供。
export function resolveDataDir(env = process.env, home = homedir()) {
  return env.AGY_PANEL_DATA_DIR || env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || join(home, '.config', 'agy-family-panel');
}

export const DEFAULT_SETTINGS = Object.freeze({
  pollSeconds: 180,
  systemNotify: true,
  rules: {
    myQuota: { enabled: true, thresholds: [80, 100] }, // 我的份额已用 ≥
    poolRemaining: { enabled: true, thresholds: [20, 5] }, // 共享周池剩余 ≤
    fiveHour: { enabled: true, thresholds: [10] }, // 5 小时额度剩余 ≤
    dailyCap: { enabled: true, thresholds: [80, 100] }, // 今日金额达上限 ≥
    lock: { enabled: true },
    reset: { enabled: true },
  },
});

const THRESHOLD_RULES = ['myQuota', 'poolRemaining', 'fiveHour', 'dailyCap'];
const FLAG_RULES = ['lock', 'reset'];

function normalizeThresholds(raw, fallback) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，\s]+/) : fallback;
  const nums = [...new Set(list.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 1000))]
    .map((n) => Math.round(n * 10) / 10)
    .sort((a, b) => a - b)
    .slice(0, 5);
  return nums.length ? nums : [...fallback];
}

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const poll = Number(src.pollSeconds);
  const out = {
    pollSeconds: Number.isFinite(poll) ? Math.min(3600, Math.max(60, Math.round(poll))) : DEFAULT_SETTINGS.pollSeconds,
    systemNotify: src.systemNotify === undefined ? DEFAULT_SETTINGS.systemNotify : Boolean(src.systemNotify),
    rules: {},
  };
  const rules = src.rules && typeof src.rules === 'object' ? src.rules : {};
  for (const key of THRESHOLD_RULES) {
    const def = DEFAULT_SETTINGS.rules[key];
    const r = rules[key] && typeof rules[key] === 'object' ? rules[key] : {};
    out.rules[key] = {
      enabled: r.enabled === undefined ? def.enabled : Boolean(r.enabled),
      thresholds: normalizeThresholds(r.thresholds, def.thresholds),
    };
  }
  for (const key of FLAG_RULES) {
    const r = rules[key] && typeof rules[key] === 'object' ? rules[key] : {};
    out.rules[key] = { enabled: r.enabled === undefined ? DEFAULT_SETTINGS.rules[key].enabled : Boolean(r.enabled) };
  }
  return out;
}

// 深合并一层：允许前端只提交改动的部分。
export function mergeSettings(current, patch = {}) {
  const p = patch && typeof patch === 'object' ? patch : {};
  return normalizeSettings({
    ...current,
    ...p,
    rules: Object.fromEntries(
      Object.keys(DEFAULT_SETTINGS.rules).map((k) => [k, { ...current.rules[k], ...(p.rules?.[k] || {}) }]),
    ),
  });
}
