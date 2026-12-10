// 读取本机 agy-family 成员配置、请求看板 API，并把结果裁剪成面板所需的最小视图。
// 成员 token 只在 sidecar 进程内使用；视图里不含 token、邮箱、IP、设备信息。
import { readFile } from 'node:fs/promises';

export const POOLS = [
  { key: 'gemini', label: 'Gemini' },
  { key: 'thirdParty', label: 'Claude / GPT' },
];

export class PanelError extends Error {
  // transient：可重试的瞬时错误（网络、超时、5xx、坏 JSON）；detail：写日志用的诊断信息
  constructor(code, message, { transient = false, detail = null } = {}) {
    super(message);
    this.code = code;
    this.transient = transient;
    this.detail = detail;
  }
}

export async function readClientConfig(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new PanelError('not_joined', '本机还没有加入家庭组：请先运行 agy-family join "<邀请链接>"');
  }
  let cfg;
  try {
    cfg = JSON.parse(raw.replace(/^﻿/, ''));
  } catch {
    throw new PanelError('bad_config', `无法解析 ${path}`);
  }
  const url = String(cfg.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url) || !cfg.token) {
    throw new PanelError('not_joined', '本机的 agy-family 配置缺少看板地址或成员 token，请重新 join');
  }
  return { url, token: String(cfg.token), memberId: cfg.memberId || '', boardTitle: cfg.boardTitle || '' };
}

function describeNetworkError(err, timeoutMs) {
  if (err?.name === 'TimeoutError') return `超时（${Math.round(timeoutMs / 1000)} 秒）`;
  if (err?.name === 'AbortError') return '请求被中止';
  const code = err?.cause?.code || err?.code;
  return code ? `${code}` : String(err?.message || err);
}

// 诊断信息只写本机日志：状态、类型、长度、CF 请求 ID、正文开头（压缩空白，截断）
function diagnose(res, text) {
  const h = (k) => (typeof res.headers?.get === 'function' ? res.headers.get(k) : null);
  return {
    status: res.status,
    contentType: h('content-type'),
    length: text.length,
    contentLength: h('content-length'),
    cfRay: h('cf-ray'),
    head: text.slice(0, 120).replace(/\s+/g, ' '),
  };
}

async function fetchOnce(cfg, period, { fetchImpl, timeoutMs }) {
  const target = `${cfg.url}/api/board?period=${encodeURIComponent(period)}`;
  // 超时覆盖"建立连接 + 读完正文"整个过程
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetchImpl(target, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      signal,
    });
  } catch (err) {
    throw new PanelError('network', `连接看板失败：${describeNetworkError(err, timeoutMs)}`, { transient: true });
  }
  if (res.status === 401 || res.status === 403) {
    throw new PanelError('auth', '看板拒绝了本机的成员 token（可能已被移出家庭组），请重新 join');
  }
  // 先完整读出正文：读取中断（超时、连接重置）与"内容不是 JSON"是两类不同的问题
  let text;
  try {
    text = await res.text();
  } catch (err) {
    throw new PanelError('network', `读取看板响应时中断：${describeNetworkError(err, timeoutMs)}`, { transient: true });
  }
  if (!res.ok) {
    throw new PanelError('http', `看板返回 HTTP ${res.status}`, {
      transient: res.status >= 500 || res.status === 429,
      detail: diagnose(res, text),
    });
  }
  try {
    return JSON.parse(text);
  } catch {
    const d = diagnose(res, text);
    throw new PanelError('bad_json', `看板返回的不是有效 JSON（${d.contentType || '无 content-type'}，${d.length} 字节）`, {
      transient: true,
      detail: d,
    });
  }
}

// 瞬时错误自动重试（默认共 3 次，间隔 1s、2s）；鉴权等确定性错误立即抛出。
// onRetry(err, attempt) 用于记录被重试吞掉的失败，方便事后排查。
export async function fetchBoard(cfg, period, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  retries = 2,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onRetry = () => {},
} = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(cfg, period, { fetchImpl, timeoutMs });
    } catch (err) {
      if (!err?.transient || attempt >= retries) {
        if (err instanceof PanelError) err.attempts = attempt + 1;
        throw err;
      }
      onRetry(err, attempt + 1);
      await sleep(1000 * (attempt + 1));
    }
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v : '');

function poolInfo(board, { key, label }) {
  const sp = board.summary?.subscriptionPools?.[key];
  const mq = board.masterSubscriptionQuota?.[key];
  const configured = Boolean(board.masterSubscriptionQuota?.configured);
  return {
    key,
    label,
    available: Boolean(sp?.available || (configured && mq)),
    weeklyRemainingPct: num(sp?.remainingPct) ?? num(mq?.weeklyPct),
    weeklyResetAt: num(sp?.resetAt) ?? num(mq?.weeklyResetAt),
    fiveHourRemainingPct: num(mq?.fiveHourPct),
    fiveHourResetAt: num(mq?.fiveHourResetAt),
    status: str(mq?.status) || null,
    pending: sp?.status === 'pending',
    coveredMembers: num(sp?.coveredMembers),
    memberCount: num(sp?.memberCount),
  };
}

function memberPools(m) {
  const out = {};
  for (const { key } of POOLS) {
    const p = m.subscriptionUsage?.[key];
    out[key] = p?.available
      ? {
          memberPoolPct: num(p.memberPoolPct),
          quotaUsedPct: num(p.quotaUsedPct),
          status: str(p.status) || null,
          provisional: Boolean(p.provisional),
        }
      : null;
  }
  return out;
}

function memberView(m, meId) {
  const lock = m.lock && typeof m.lock === 'object' ? m.lock : null;
  return {
    id: str(m.id),
    name: str(m.name),
    role: str(m.role),
    color: /^#[0-9a-f]{3,8}$/i.test(m.color || '') ? m.color : null,
    online: Boolean(m.online),
    isMe: Boolean(meId) && m.id === meId,
    usedUsd: num(m.usedUsd),
    sharePct: num(m.sharePct),
    quotaPct: num(m.quotaPct),
    quotaUsedPct: num(m.quotaUsedPct),
    quotaStatus: str(m.quotaStatus) || null,
    provisional: Boolean(m.quotaProvisional),
    limitingPool: str(m.limitingQuotaPool) || null,
    capUsd: num(m.capUsd),
    capPct: num(m.capPct),
    capStatus: str(m.capStatus) || null,
    steps: num(m.steps),
    usedTokens: num(m.usedTokens),
    lastSeenAt: num(m.lastSeenAt),
    lock: lock
      ? {
          locked: Boolean(lock.locked),
          reason: str(lock.reason),
          until: num(lock.until),
          lockedAt: num(lock.lockedAt),
          lockedPools: Array.isArray(lock.lockedPools) ? lock.lockedPools.filter((s) => typeof s === 'string') : [],
        }
      : null,
    pools: memberPools(m),
  };
}

export function buildView(board, cfg, now = Date.now()) {
  const meId = board.viewer?.memberId || cfg.memberId || '';
  const members = (Array.isArray(board.members) ? board.members : []).map((m) => memberView(m, meId));
  const s = board.summary || {};
  return {
    fetchedAt: now,
    board: {
      title: str(board.boardTitle) || cfg.boardTitle || '家庭组',
      url: cfg.url,
      period: str(board.period),
      fromDate: str(board.window?.fromDate),
      toDate: str(board.window?.toDate),
      generatedAt: num(board.generatedAt),
      serverVersion: str(board.serverVersion),
      quotaMode: str(s.quotaMode || board.rules?.quotaMode),
      warnPct: num(board.rules?.warnPct),
      overQuotaAction: str(board.rules?.overQuotaAction),
      planTier: str(board.masterSubscriptionQuota?.planTier),
    },
    cycle: {
      nextResetLabel: str(board.cycleInfo?.nextResetLabel),
      daysRemaining: num(board.cycleInfo?.daysRemaining),
    },
    summary: {
      totalUsd: num(s.totalUsd),
      totalCapUsd: num(s.totalCapUsd),
      memberCount: num(s.memberCount),
      onlineCount: num(s.onlineCount),
      warnQuotaCount: num(s.warnQuotaCount),
      overQuotaCount: num(s.overQuotaCount),
    },
    pools: POOLS.map((p) => poolInfo(board, p)),
    me: members.find((m) => m.isMe) || null,
    members,
  };
}
