// 演示数据：`node scripts/dev.mjs --demo` 使用，也用于生成 README 截图。
// 全部为虚构成员与数值，不连接任何看板。
const H = 3_600_000;

export function demoBoard(period = 'today', now = Date.now()) {
  const scale = period === 'today' ? 1 : period === '7d' ? 5.2 : 14.8;
  const cap = period === 'today' ? 10 : period === '7d' ? 50 : 150;
  const member = (id, name, role, color, online, usd, quotaUsed, pools) => ({
    id, name, role, color, online,
    usedUsd: Math.round(usd * scale * 100) / 100,
    sharePct: 0,
    quotaPct: 25, quotaUsedPct: quotaUsed, quotaStatus: quotaUsed > 100 ? 'over' : quotaUsed >= 80 ? 'warn' : 'ok',
    quotaProvisional: false, limitingQuotaPool: 'gemini',
    capUsd: cap, capPct: Math.round(((usd * scale) / cap) * 1000) / 10,
    lastSeenAt: now - (online ? 2 : 300) * 60_000,
    lock: { locked: false, reason: '', until: null, lockedAt: null, lockedPools: [] },
    subscriptionUsage: {
      gemini: { available: true, memberPoolPct: pools[0] / 4, quotaUsedPct: pools[0], status: pools[0] > 100 ? 'over' : pools[0] >= 80 ? 'warn' : 'ok', provisional: false },
      thirdParty: { available: true, memberPoolPct: pools[1] / 4, quotaUsedPct: pools[1], status: pools[1] > 100 ? 'over' : pools[1] >= 80 ? 'warn' : 'ok', provisional: false },
    },
  });
  const members = [
    member('demo_me', '小明', 'member', '#3b7dd8', true, 6.4, 86.4, [64.2, 86.4]),
    member('demo_mom', '妈妈', 'manager', '#e5534b', true, 3.1, 41.5, [41.5, 12.0]),
    member('demo_dad', '爸爸', 'member', '#2da44e', false, 1.2, 18.0, [18.0, 6.3]),
    member('demo_sis', '小红', 'member', '#a371f7', true, 0.4, 6.1, [6.1, 0]),
  ];
  const total = members.reduce((s, m) => s + m.usedUsd, 0);
  for (const m of members) m.sharePct = Math.round((m.usedUsd / total) * 1000) / 10;
  return {
    boardTitle: '我们家的 Antigravity',
    period,
    window: { fromDate: '2026-12-10', toDate: '2026-12-10' },
    generatedAt: now,
    serverVersion: '0.6.57',
    rules: { warnPct: 80, overQuotaAction: 'notify', quotaMode: 'subscription' },
    cycleInfo: { nextResetLabel: '1/1', daysRemaining: 22 },
    viewer: { memberId: 'demo_me' },
    summary: {
      quotaMode: 'subscription', totalUsd: Math.round(total * 100) / 100, memberCount: 4, onlineCount: 3,
      subscriptionPools: {
        gemini: { available: true, remainingPct: 42.5, resetAt: now + 67 * H, status: 'ready', coveredMembers: 4, memberCount: 4 },
        thirdParty: { available: true, remainingPct: 18.4, resetAt: now + 121 * H, status: 'ready', coveredMembers: 4, memberCount: 4 },
      },
    },
    masterSubscriptionQuota: {
      configured: true, planTier: 'Google AI Ultra',
      gemini: { status: 'ok', fiveHourPct: 76, fiveHourResetAt: now + 3.2 * H, weeklyPct: 42.5, weeklyResetAt: now + 67 * H },
      thirdParty: { status: 'ok', fiveHourPct: 35, fiveHourResetAt: now + 1.5 * H, weeklyPct: 18.4, weeklyResetAt: now + 121 * H },
    },
    members,
  };
}
