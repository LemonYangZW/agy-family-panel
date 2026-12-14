// 多家庭组（agy-family ≥ 0.7，client.json v2）：读取本机加入的全部家庭组，
// 识别 Antigravity 桌面版当前登录的 Google 账号，选出与之绑定的家庭组。
// 邮箱只在本机做 SHA-256 比对（与 agy-family 的 expectedEmailHash 一致）；交给面板的只有打码提示。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PanelError } from './board.mjs';

const ACTIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 与 agy-family 的 active-account.json 有效期一致
const SHA256_RE = /^[a-f0-9]{64}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normEmail = (v) => {
  const s = String(v || '').trim().toLowerCase();
  return EMAIL_RE.test(s) ? s : '';
};
const normHash = (v) => {
  const s = String(v || '').trim().toLowerCase();
  return SHA256_RE.test(s) ? s : '';
};
const hashEmail = (email) => createHash('sha256').update(email).digest('hex');

export function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local.length <= 1 ? '' : local.slice(0, Math.min(2, local.length - 1))}***@${domain}`;
}

function parseJson(raw) {
  return JSON.parse(String(raw).replace(/^﻿/, ''));
}

function normalizeMembership(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').trim().replace(/\/+$/, '');
  const token = String(raw.token || '').trim();
  if (!/^https?:\/\//.test(url) || !token) return null;
  return {
    id: String(raw.id || '').trim() || fallbackId,
    url,
    token,
    memberId: String(raw.memberId || '').trim(),
    boardTitle: String(raw.boardTitle || ''),
    expectedEmailHash: normHash(raw.expectedEmailHash),
  };
}

// 兼容两种格式：v2 { activeId, memberships: [...] } 与旧版单组对象。
export async function readMemberships(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new PanelError('not_joined', '本机还没有加入家庭组：请先运行 agy-family join "<邀请链接>"');
  }
  let cfg;
  try {
    cfg = parseJson(raw);
  } catch {
    throw new PanelError('bad_config', `无法解析 ${path}`);
  }
  const list = Array.isArray(cfg?.memberships)
    ? cfg.memberships.map((m, i) => normalizeMembership(m, i === 0 ? 'primary' : `grp_${i + 1}`))
    : [normalizeMembership(cfg, 'primary')];
  const seen = new Set();
  const memberships = list.filter((m) => m && !seen.has(m.id) && seen.add(m.id));
  if (!memberships.length) {
    throw new PanelError('not_joined', '本机的 agy-family 配置缺少看板地址或成员 token，请重新 join');
  }
  const activeId = memberships.some((m) => m.id === cfg.activeId) ? cfg.activeId : memberships[0].id;
  return { activeId, memberships };
}

export function desktopAppStoragePaths({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (platform === 'darwin') return [join(home, 'Library', 'Application Support', 'Antigravity', 'app_storage.json')];
  if (platform === 'win32') {
    return [
      join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity', 'app_storage.json'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Antigravity', 'app_storage.json'),
    ];
  }
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity', 'app_storage.json')];
}

const readJsonSync = (path) => {
  try {
    return parseJson(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

// 当前账号：优先读桌面版登录记录；读不到时退回 agy-family 缓存的账号哈希（只有哈希，没有可显示的邮箱）。
// 返回 { emailHash, maskedEmail, source } 或 null（无法确定）。
export function readActiveAccount({ env = process.env, home = homedir(), platform = process.platform, now = Date.now() } = {}) {
  for (const path of desktopAppStoragePaths({ env, home, platform })) {
    const s = readJsonSync(path);
    const email = normEmail(s?.['agy.onboarding.lastLoginUsername'] || s?.['agy.auth.email'] || s?.email || s?.userEmail || s?.account?.email);
    if (email) return { emailHash: hashEmail(email), maskedEmail: maskEmail(email), source: 'desktop' };
  }
  const cache = readJsonSync(join(home, '.config', 'agy-family', 'active-account.json'));
  for (const entry of [cache?.desktop, cache?.ide, cache]) {
    const h = normHash(entry?.emailHash);
    if (h && now - Number(entry.observedAt || 0) <= ACTIVE_CACHE_TTL_MS) return { emailHash: h, maskedEmail: '', source: 'cache' };
  }
  return null;
}

// 与 agy-family 的 resolveMembershipForAccount 规则一致：精确匹配 → 未绑定邮箱的组 → 回退到 activeId。
// match：exact | unbound | mismatch（当前账号不属于任何已加入的家庭组）| unknown（识别不出当前账号）
export function resolveMembership({ activeId, memberships }, emailHash) {
  const fallback = memberships.find((m) => m.id === activeId) || memberships[0];
  const h = normHash(emailHash);
  if (!h) return { membership: fallback, match: 'unknown' };
  const exact = memberships.find((m) => m.expectedEmailHash === h);
  if (exact) return { membership: exact, match: 'exact' };
  const unbound = memberships.find((m) => !m.expectedEmailHash);
  if (unbound) return { membership: unbound, match: 'unbound' };
  return { membership: fallback, match: 'mismatch' };
}
