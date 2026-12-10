import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildView } from '../sidecars/panel/lib/board.mjs';
import { composeToasts, detectResets, evaluateAlerts, markSent, pickNotifications } from '../sidecars/panel/lib/alerts.mjs';
import { mergeSettings, normalizeSettings } from '../sidecars/panel/lib/config.mjs';
import { createService } from '../sidecars/panel/lib/service.mjs';

const NOW = 1_796_884_000_000;
const H = 3_600_000;

function sampleBoard(over = {}) {
  return {
    boardTitle: '测试家庭组',
    period: 'today',
    window: { fromDate: '2026-12-10', toDate: '2026-12-10' },
    generatedAt: NOW,
    serverVersion: '0.6.57',
    rules: { warnPct: 80, overQuotaAction: 'notify', quotaMode: 'subscription' },
    cycleInfo: { nextResetLabel: '1/1', daysRemaining: 22 },
    viewer: { memberId: 'mem_me' },
    summary: {
      quotaMode: 'subscription',
      totalUsd: 100,
      memberCount: 2,
      onlineCount: 1,
      subscriptionPools: {
        gemini: { available: true, remainingPct: 15, resetAt: NOW + 50 * H, status: 'ready', coveredMembers: 2, memberCount: 2 },
        thirdParty: { available: true, remainingPct: 72.9, resetAt: NOW + 100 * H, status: 'pending', coveredMembers: 1, memberCount: 2 },
      },
    },
    masterSubscriptionQuota: {
      configured: true,
      planTier: 'Google AI Ultra',
      gemini: { status: 'ok', fiveHourPct: 100, fiveHourResetAt: NOW + 2 * H, weeklyPct: 15, weeklyResetAt: NOW + 50 * H },
      thirdParty: { status: 'ok', fiveHourPct: 8, fiveHourResetAt: NOW + H, weeklyPct: 72.9, weeklyResetAt: NOW + 100 * H },
    },
    members: [
      {
        id: 'mem_me', name: '我', role: 'member', color: '#3b7dd8', online: true,
        usedUsd: 8.5, sharePct: 9.7, quotaPct: 33, quotaUsedPct: 82.1, quotaStatus: 'warn', quotaProvisional: true,
        capUsd: 10, capPct: 85, capStatus: 'warn', lastSeenAt: NOW,
        email: 'secret@example.com', lastIp: '1.2.3.4', recentDevices: [{ id: 'dev' }], lastDeviceTag: 'abcd',
        lock: { locked: false, reason: '', until: null, lockedAt: null },
        subscriptionUsage: {
          gemini: { available: true, memberPoolPct: 10.8, quotaUsedPct: 32.7, status: 'ok', provisional: false },
          thirdParty: { available: true, memberPoolPct: 27.1, quotaUsedPct: 82.1, status: 'warn', provisional: true },
        },
      },
      {
        id: 'mem_other', name: '其他人', role: 'manager', color: 'red;background:url(x)', online: false,
        usedUsd: 91.5, quotaStatus: 'over', email: 'other@example.com', lastIp: '5.6.7.8',
        subscriptionUsage: { gemini: { available: true, quotaUsedPct: 167.9, status: 'over' } },
      },
    ],
    ...over,
  };
}

const CFG = { url: 'https://family.example', token: 'tok_SECRET', memberId: 'mem_me', boardTitle: '' };

test('buildView 只保留白名单字段，不泄露 token / 邮箱 / IP / 设备', () => {
  const view = buildView(sampleBoard(), CFG, NOW);
  const text = JSON.stringify(view);
  for (const secret of ['tok_SECRET', 'secret@example.com', 'other@example.com', '1.2.3.4', '5.6.7.8', 'abcd']) {
    assert.ok(!text.includes(secret), `视图中不应包含 ${secret}`);
  }
  assert.equal(view.me.id, 'mem_me');
  assert.equal(view.me.pools.thirdParty.quotaUsedPct, 82.1);
  assert.equal(view.members[1].color, null, '非法颜色值应被丢弃');
  assert.equal(view.pools[1].fiveHourRemainingPct, 8);
});

test('evaluateAlerts 命中各类阈值并按严重程度排序', () => {
  const view = buildView(sampleBoard(), CFG, NOW);
  const alerts = evaluateAlerts(view, normalizeSettings(), NOW);
  const keys = alerts.map((a) => a.key);
  assert.deepEqual(new Set(keys), new Set([
    'myQuota:thirdParty:80', // 82.1% ≥ 80
    'poolRemaining:gemini:20', // 15% ≤ 20
    'fiveHour:thirdParty:10', // 8% ≤ 10
    'dailyCap:80', // 85% ≥ 80
  ]));
  assert.ok(alerts.every((a, i) => i === 0 || !(a.level === 'danger' && alerts[i - 1].level !== 'danger')));
  assert.match(alerts.find((a) => a.key.startsWith('myQuota')).body, /估算/);
});

test('只取最高档：超过 100% 时只报 100 档，不同时报 80 档', () => {
  const b = sampleBoard();
  b.members[0].subscriptionUsage.thirdParty.quotaUsedPct = 120;
  const alerts = evaluateAlerts(buildView(b, CFG, NOW), normalizeSettings(), NOW);
  const mine = alerts.filter((a) => a.rule === 'myQuota');
  assert.deepEqual(mine.map((a) => a.key), ['myQuota:thirdParty:100']);
  assert.equal(mine[0].level, 'danger');
});

test('剩余类阈值取最严重一档', () => {
  const b = sampleBoard();
  b.summary.subscriptionPools.gemini.remainingPct = 3;
  const a = evaluateAlerts(buildView(b, CFG, NOW), normalizeSettings(), NOW).find((x) => x.rule === 'poolRemaining');
  assert.equal(a.key, 'poolRemaining:gemini:5');
  assert.equal(a.level, 'danger');
});

test('今日金额上限只在 today 时段判断', () => {
  const view = buildView(sampleBoard({ period: '7d' }), CFG, NOW);
  assert.ok(!evaluateAlerts(view, normalizeSettings(), NOW).some((a) => a.rule === 'dailyCap'));
});

test('关闭规则后不再产生对应提醒', () => {
  const s = mergeSettings(normalizeSettings(), { rules: { fiveHour: { enabled: false } } });
  const alerts = evaluateAlerts(buildView(sampleBoard(), CFG, NOW), s, NOW);
  assert.ok(!alerts.some((a) => a.rule === 'fiveHour'));
});

test('锁定提醒', () => {
  const b = sampleBoard();
  b.members[0].lock = { locked: true, reason: 'Claude 超额', until: NOW + 3 * H, lockedAt: NOW - H, lockedPools: ['thirdParty'] };
  const a = evaluateAlerts(buildView(b, CFG, NOW), normalizeSettings(), NOW).find((x) => x.rule === 'lock');
  assert.ok(a);
  assert.equal(a.level, 'danger');
  assert.match(a.body, /thirdParty/);
});

test('去重：同一周期同一档只通知一次，新周期重新通知', () => {
  const state = {};
  const view = buildView(sampleBoard(), CFG, NOW);
  const s = normalizeSettings();
  const first = pickNotifications(evaluateAlerts(view, s, NOW), state);
  assert.equal(first.length, 4);
  markSent(state, first, NOW);
  assert.equal(pickNotifications(evaluateAlerts(view, s, NOW), state).length, 0);

  const b2 = sampleBoard();
  b2.summary.subscriptionPools.gemini.resetAt = NOW + 200 * H; // 新周期
  const again = pickNotifications(evaluateAlerts(buildView(b2, CFG, NOW), s, NOW), state);
  assert.deepEqual(again.map((a) => a.key), ['poolRemaining:gemini:20']);
});

test('detectResets：重置时间变化且旧重置时间已过时产生一次性事件', () => {
  const s = normalizeSettings();
  const state = {};
  const v1 = buildView(sampleBoard(), CFG, NOW);
  assert.equal(detectResets(v1, s, state, NOW).length, 0, '首次只记录，不报');
  const later = NOW + 51 * H; // 已过旧的 gemini 重置时间
  const b2 = sampleBoard();
  b2.summary.subscriptionPools.gemini.resetAt = later + 168 * H;
  b2.summary.subscriptionPools.gemini.remainingPct = 100;
  const ev = detectResets(buildView(b2, CFG, later), s, state, later);
  assert.deepEqual(ev.map((e) => e.key), ['reset:gemini']);
});

test('composeToasts：超过两条时合并', () => {
  const items = [1, 2, 3].map((i) => ({ title: `t${i}`, body: `b${i}` }));
  const toasts = composeToasts(items);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].title, /3 条/);
  assert.equal(composeToasts(items.slice(0, 2)).length, 2);
});

test('normalizeSettings 校验阈值与间隔', () => {
  const s = normalizeSettings({ pollSeconds: 5, rules: { myQuota: { thresholds: '90，abc, 70, 70' } } });
  assert.equal(s.pollSeconds, 60);
  assert.deepEqual(s.rules.myQuota.thresholds, [70, 90]);
  assert.deepEqual(normalizeSettings({ rules: { myQuota: { thresholds: 'x' } } }).rules.myQuota.thresholds, [80, 100]);
});

test('service：端到端 tick → 通知一次 → 再次 tick 不重复；token 错误给出提示', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'afp-'));
  const clientPath = join(dir, 'client.json');
  writeFileSync(clientPath, JSON.stringify(CFG));
  const sent = [];
  let status = 200;
  const fetchImpl = async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer tok_SECRET');
    assert.match(url, /\/api\/board\?period=/);
    return { ok: status === 200, status, json: async () => sampleBoard() };
  };
  const svc = createService({
    dataDir: join(dir, 'data'),
    clientPath,
    fetchImpl,
    now: () => NOW,
    notifier: { notify: async (t, b) => (sent.push({ t, b }), { ok: true }) },
    log: () => {},
  });
  await svc._tick();
  assert.equal(sent.length, 1, '4 条提醒应合并为 1 条系统通知');
  await svc._tick();
  assert.equal(sent.length, 1, '同一周期不重复通知');

  const st = await svc.getState('today');
  assert.equal(st.ok, true);
  assert.equal(st.alerts.length, 4);
  assert.ok(!JSON.stringify(st).includes('tok_SECRET'));

  status = 401;
  const r = await svc.refresh('7d');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'auth');

  const missing = createService({ dataDir: join(dir, 'd2'), clientPath: join(dir, 'nope.json'), fetchImpl, notifier: { notify: async () => ({ ok: true }) }, log: () => {} });
  const m = await missing.getState('today');
  assert.equal(m.error.code, 'not_joined');
});
