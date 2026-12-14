import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildView, fetchBoard } from '../sidecars/panel/lib/board.mjs';
import { composeToasts, detectResets, evaluateAlerts, markSent, pickNotifications } from '../sidecars/panel/lib/alerts.mjs';
import { mergeSettings, normalizeSettings } from '../sidecars/panel/lib/config.mjs';
import { maskEmail, readActiveAccount, readMemberships, resolveMembership } from '../sidecars/panel/lib/membership.mjs';
import { createService } from '../sidecars/panel/lib/service.mjs';

const NOW = 1_796_884_000_000;
const H = 3_600_000;

// 模拟 fetch Response：text 可以是字符串，或在读取时抛错的函数（模拟正文读取中断）
function fakeResponse(status, text, headers = {}) {
  const h = new Map(Object.entries({ 'content-type': 'application/json; charset=utf-8', ...headers }));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => h.get(k.toLowerCase()) ?? null },
    text: async () => (typeof text === 'function' ? text() : text),
  };
}
const noSleep = async () => {};
const noAccount = () => null; // 测试不读取本机真实登录信息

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
    return fakeResponse(status, JSON.stringify(sampleBoard()));
  };
  const svc = createService({
    dataDir: join(dir, 'data'),
    clientPath,
    readAccount: noAccount,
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

  const missing = createService({ dataDir: join(dir, 'd2'), clientPath: join(dir, 'nope.json'), readAccount: noAccount, fetchImpl, notifier: { notify: async () => ({ ok: true }) }, log: () => {} });
  const m = await missing.getState('today');
  assert.equal(m.error.code, 'not_joined');
});

// ---------- 看板请求：错误分类与重试 ----------

function scripted(responses) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  return { impl, calls };
}

test('fetchBoard：偶发坏 JSON 自动重试后成功，并回调 onRetry 记录诊断', async () => {
  const { impl, calls } = scripted([
    fakeResponse(200, '{"boardTitle":"x", "members": [', { 'cf-ray': 'abc-NRT' }),
    fakeResponse(200, JSON.stringify(sampleBoard())),
  ]);
  const retried = [];
  const board = await fetchBoard(CFG, 'today', { fetchImpl: impl, sleep: noSleep, onRetry: (e, n) => retried.push([e, n]) });
  assert.equal(board.boardTitle, '测试家庭组');
  assert.equal(calls.length, 2);
  assert.equal(retried.length, 1);
  assert.equal(retried[0][0].code, 'bad_json');
  assert.equal(retried[0][0].detail.cfRay, 'abc-NRT');
});

test('fetchBoard：正文读取超时报"读取中断"而不是"不是有效 JSON"', async () => {
  const timeout = () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; };
  const { impl, calls } = scripted([fakeResponse(200, timeout)]);
  await assert.rejects(fetchBoard(CFG, 'today', { fetchImpl: impl, sleep: noSleep }), (err) => {
    assert.equal(err.code, 'network');
    assert.match(err.message, /读取看板响应时中断：超时/);
    assert.equal(err.transient, true);
    assert.equal(err.attempts, 3);
    return true;
  });
  assert.equal(calls.length, 3, '默认共尝试 3 次');
});

test('fetchBoard：连接重置归为网络错误并重试', async () => {
  const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const { impl, calls } = scripted([reset, fakeResponse(200, JSON.stringify(sampleBoard()))]);
  await fetchBoard(CFG, 'today', { fetchImpl: impl, sleep: noSleep });
  assert.equal(calls.length, 2);
});

test('fetchBoard：持续返回 HTML 时给出内容类型和字节数', async () => {
  const html = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>challenge</body></html>';
  const { impl } = scripted([fakeResponse(200, html, { 'content-type': 'text/html; charset=UTF-8' })]);
  await assert.rejects(fetchBoard(CFG, 'today', { fetchImpl: impl, sleep: noSleep }), (err) => {
    assert.equal(err.code, 'bad_json');
    assert.match(err.message, /text\/html/);
    assert.match(err.message, new RegExp(`${html.length} 字节`));
    assert.match(err.detail.head, /Just a moment/);
    return true;
  });
});

test('fetchBoard：5xx 重试，4xx 与鉴权失败不重试', async () => {
  const a = scripted([fakeResponse(502, 'bad gateway'), fakeResponse(200, JSON.stringify(sampleBoard()))]);
  await fetchBoard(CFG, 'today', { fetchImpl: a.impl, sleep: noSleep });
  assert.equal(a.calls.length, 2);

  const b = scripted([fakeResponse(404, 'nope')]);
  await assert.rejects(fetchBoard(CFG, 'today', { fetchImpl: b.impl, sleep: noSleep }), { code: 'http' });
  assert.equal(b.calls.length, 1);

  const c = scripted([fakeResponse(401, '{}')]);
  await assert.rejects(fetchBoard(CFG, 'today', { fetchImpl: c.impl, sleep: noSleep }), { code: 'auth' });
  assert.equal(c.calls.length, 1);
});

test('service：瞬时失败保留旧数据、标记 transient，并把诊断写进日志', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'afp-'));
  const clientPath = join(dir, 'client.json');
  writeFileSync(clientPath, JSON.stringify(CFG));
  let mode = 'ok';
  const fetchImpl = async () => (mode === 'ok'
    ? fakeResponse(200, JSON.stringify(sampleBoard()))
    : fakeResponse(200, '<html>oops</html>', { 'content-type': 'text/html' }));
  const lines = [];
  const svc = createService({
    dataDir: join(dir, 'data'), clientPath, readAccount: noAccount, fetchImpl, sleep: noSleep, now: () => NOW,
    notifier: { notify: async () => ({ ok: true }) }, log: (...a) => lines.push(a.join(' ')),
  });
  await svc.refresh('today');
  mode = 'html';
  const st = await svc.refresh('today');
  assert.equal(st.ok, false);
  assert.equal(st.error.transient, true);
  assert.ok(st.view, '应保留上一次成功的数据');
  assert.ok(lines.some((l) => /attempt 1 failed, retrying: \[bad_json\]/.test(l)), '重试也要写日志');
  assert.ok(lines.some((l) => /failed after 3 attempt\(s\): \[bad_json\].*"contentType":"text\/html"/.test(l)), '最终失败附诊断');
  assert.ok(!lines.join('\n').includes('tok_SECRET'), '日志不得包含 token');
});

// ---------- 多家庭组：按当前登录账号选择 ----------

const sha = (email) => createHash('sha256').update(email).digest('hex');
const HASH_A = sha('alice@gmail.com');
const HASH_B = sha('bob@gmail.com');
const GROUPS_V2 = {
  version: 2,
  activeId: 'grp_b',
  // 顶层字段是 agy-family 为兼容旧版写入的 active 组副本，应以 memberships 为准
  url: 'https://b.example', token: 'tok_B',
  memberships: [
    { id: 'primary', url: 'https://a.example/', token: 'tok_A', memberId: 'mem_a', boardTitle: 'A 家', expectedEmailHash: HASH_A.toUpperCase() },
    { id: 'grp_b', url: 'https://b.example', token: 'tok_B', memberId: 'mem_b', boardTitle: 'B 家', expectedEmailHash: HASH_B },
    { id: 'broken', url: 'not-a-url', token: 'x' },
  ],
};

function tmpFile(name, data) {
  const dir = mkdtempSync(join(tmpdir(), 'afp-'));
  const path = join(dir, name);
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  return { dir, path };
}

test('readMemberships：兼容 v2 多组与旧版单组，丢弃无效条目', async () => {
  const v2 = await readMemberships(tmpFile('client.json', GROUPS_V2).path);
  assert.deepEqual(v2.memberships.map((m) => m.id), ['primary', 'grp_b']);
  assert.equal(v2.activeId, 'grp_b');
  assert.equal(v2.memberships[0].url, 'https://a.example', '去掉末尾斜杠');
  assert.equal(v2.memberships[0].expectedEmailHash, HASH_A, '哈希统一为小写');

  const legacy = await readMemberships(tmpFile('client.json', '\uFEFF' + JSON.stringify(CFG)).path);
  assert.equal(legacy.memberships.length, 1);
  assert.equal(legacy.activeId, 'primary');
  assert.equal(legacy.memberships[0].token, 'tok_SECRET');

  const stale = await readMemberships(tmpFile('client.json', { ...GROUPS_V2, activeId: 'gone' }).path);
  assert.equal(stale.activeId, 'primary', 'activeId 失效时回退到第一个组');

  await assert.rejects(readMemberships(tmpFile('client.json', { memberships: [{ url: 'x' }] }).path), { code: 'not_joined' });
  await assert.rejects(readMemberships(tmpFile('client.json', '{oops').path), { code: 'bad_config' });
});

test('resolveMembership：精确匹配 → 未绑定组 → 回退到 activeId', async () => {
  const groups = await readMemberships(tmpFile('client.json', GROUPS_V2).path);
  assert.deepEqual(pick(resolveMembership(groups, HASH_A)), ['primary', 'exact']);
  assert.deepEqual(pick(resolveMembership(groups, HASH_B.toUpperCase())), ['grp_b', 'exact']);
  assert.deepEqual(pick(resolveMembership(groups, sha('carol@gmail.com'))), ['grp_b', 'mismatch']);
  assert.deepEqual(pick(resolveMembership(groups, '')), ['grp_b', 'unknown']);

  const withUnbound = { activeId: 'primary', memberships: [groups.memberships[0], { ...groups.memberships[1], expectedEmailHash: '' }] };
  assert.deepEqual(pick(resolveMembership(withUnbound, sha('carol@gmail.com'))), ['grp_b', 'unbound']);

  function pick(r) { return [r.membership.id, r.match]; }
});

test('readActiveAccount：优先读桌面版登录记录，其次读 agy-family 的账号缓存', () => {
  const home = mkdtempSync(join(tmpdir(), 'afp-home-'));
  const env = { XDG_CONFIG_HOME: join(home, 'xdg') };
  const opts = { home, env, platform: 'linux', now: NOW };
  assert.equal(readActiveAccount(opts), null, '什么都没有时返回 null');

  const cacheDir = join(home, '.config', 'agy-family');
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, 'active-account.json'), JSON.stringify({
    emailHash: HASH_A, observedAt: NOW - 25 * H, // 过期
    desktop: { emailHash: HASH_B, observedAt: NOW - H },
  }));
  assert.deepEqual(readActiveAccount(opts), { emailHash: HASH_B, maskedEmail: '', source: 'cache' });

  mkdirSync(join(env.XDG_CONFIG_HOME, 'Antigravity'), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, 'Antigravity', 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': ' Alice@Gmail.com ' }));
  assert.deepEqual(readActiveAccount(opts), { emailHash: HASH_A, maskedEmail: 'al***@gmail.com', source: 'desktop' });

  assert.equal(maskEmail('a@x.io'), '***@x.io');
  assert.equal(maskEmail('ab@x.io'), 'a***@x.io');
});

test('service：按当前账号选择家庭组，切换账号后换组并清空旧组缓存', async () => {
  const { dir, path: clientPath } = tmpFile('client.json', GROUPS_V2);
  let account = { emailHash: HASH_A, maskedEmail: 'al***@gmail.com', source: 'desktop' };
  const tokens = [];
  const fetchImpl = async (url, opts) => {
    const token = opts.headers.Authorization.replace('Bearer ', '');
    tokens.push(token);
    const title = token === 'tok_A' ? 'A 家' : 'B 家';
    return fakeResponse(200, JSON.stringify(sampleBoard({ boardTitle: title, viewer: { memberId: 'mem_me' } })));
  };
  const svc = createService({
    dataDir: join(dir, 'data'), clientPath, readAccount: () => account, fetchImpl, sleep: noSleep, now: () => NOW,
    notifier: { notify: async () => ({ ok: true }) }, log: () => {},
  });

  const a = await svc.getState('7d');
  assert.equal(a.view.board.title, 'A 家');
  assert.deepEqual(a.view.account, { match: 'exact', maskedEmail: 'al***@gmail.com', groupCount: 2 });
  assert.ok(!JSON.stringify(a).includes('alice@gmail.com'), '视图里不出现完整邮箱');
  assert.ok(!JSON.stringify(a).includes(HASH_A), '视图里不出现邮箱哈希');

  account = { emailHash: HASH_B, maskedEmail: 'bo***@gmail.com', source: 'desktop' };
  await svc.refresh('today');
  const b = await svc.getState('7d'); // 7d 缓存属于 A 组，换组后必须重新拉取
  assert.equal(b.view.board.title, 'B 家');
  assert.deepEqual(tokens, ['tok_A', 'tok_B', 'tok_B']);

  account = { emailHash: sha('carol@gmail.com'), maskedEmail: 'ca***@gmail.com', source: 'desktop' };
  const c = await svc.refresh('today');
  assert.equal(c.view.account.match, 'mismatch');
  assert.equal(c.view.board.title, 'B 家', '不属于任何组时显示 activeId 对应的组');
});

// ---------- agy-family 0.7.9：分池份额与不限量池 ----------

test('分池份额：提醒使用该池自己的份额；不限量池不判超额', () => {
  const b = sampleBoard();
  const su = b.members[0].subscriptionUsage;
  su.gemini = { ...su.gemini, quotaPct: 50, quotaUsedPct: 90, status: 'warn' };
  su.thirdParty = { ...su.thirdParty, quotaPct: 20, unlimited: true, quotaUsedPct: null, status: 'ok' };
  const view = buildView(b, CFG, NOW);
  assert.equal(view.me.pools.gemini.quotaPct, 50);
  assert.equal(view.me.pools.thirdParty.unlimited, true);
  assert.equal(view.me.pools.gemini.unlimited, false, '旧字段缺省为 false');

  const mine = evaluateAlerts(view, normalizeSettings(), NOW).filter((a) => a.rule === 'myQuota');
  assert.deepEqual(mine.map((a) => a.key), ['myQuota:gemini:80'], '不限量的 Claude 池不报');
  assert.match(mine[0].body, /分到 50%/, '用 Gemini 池自己的份额，而不是顶层 33%');
});

test('未分配份额（0%）的池：提醒标题说明没有份额，而不是"已用 100.1%"', () => {
  const b = sampleBoard();
  b.members[0].quotaPct = 0;
  b.members[0].subscriptionUsage.gemini = { available: true, quotaPct: 0, memberPoolPct: 2.4, quotaUsedPct: 100.1, status: 'over' };
  const a = evaluateAlerts(buildView(b, CFG, NOW), normalizeSettings(), NOW).find((x) => x.key === 'myQuota:gemini:100');
  assert.ok(a);
  assert.equal(a.level, 'danger');
  assert.match(a.title, /没有分配份额，但本周期已有用量/);
  assert.match(a.body, /任何用量都会被判为超额/);
  assert.doesNotMatch(a.body, /分到 0%/, '不再出现"分到 0% 的共享额度"');
});
