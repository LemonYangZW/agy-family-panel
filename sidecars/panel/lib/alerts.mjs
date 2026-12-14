// 用量提醒：纯函数，便于测试。
// evaluateAlerts  —— 根据当前视图算出"正在生效"的提醒条件（面板横幅显示这些）。
// detectResets    —— 检测额度周期重置这类一次性事件。
// pickNotifications / markSent —— 按 key + 周期去重，保证每个周期每档阈值只通知一次。

export function fmtPct(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}

export function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `$${v >= 100 ? v.toFixed(0) : v.toFixed(2)}`;
}

export function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  if (ms <= 60_000) return '即将';
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d} 天${h ? ` ${h} 小时` : ''}`;
  if (h > 0) return `${h} 小时${mm ? ` ${mm} 分` : ''}`;
  return `${mm} 分钟`;
}

const resetText = (at, now) => (at ? `${fmtDuration(at - now)}后重置` : '');

// v >= t 的最高一档
function highestAtLeast(v, thresholds) {
  let hit = null;
  for (const t of thresholds) if (v >= t) hit = t;
  return hit;
}

// v <= t 的最低一档（最严重）
function lowestAtMost(v, thresholds) {
  for (const t of thresholds) if (v <= t) return t;
  return null;
}

export function evaluateAlerts(view, settings, now = Date.now()) {
  const out = [];
  if (!view) return out;
  const rules = settings.rules;
  const me = view.me;

  for (const pool of view.pools) {
    // 我的份额已用（不限量的池 quotaUsedPct 为 null，自然跳过）
    const mine = me?.pools?.[pool.key];
    if (rules.myQuota.enabled && mine && mine.quotaUsedPct !== null) {
      const t = highestAtLeast(mine.quotaUsedPct, rules.myQuota.thresholds);
      if (t !== null) {
        const est = mine.provisional ? '（估算：部分成员尚未同步）' : '';
        const share = mine.quotaPct ?? me.quotaPct; // 旧版服务端没有分池份额
        out.push({
          key: `myQuota:${pool.key}:${t}`,
          rule: 'myQuota',
          pool: pool.key,
          level: t >= 100 ? 'danger' : 'warn',
          value: mine.quotaUsedPct,
          cycle: String(pool.weeklyResetAt ?? 'na'),
          // 份额为 0 时，服务端只要有用量就判超额（占池可能四舍五入成 0%），标题不写百分比
          title: share === 0
            ? `${pool.label} 池：你没有分配份额，但本周期已有用量`
            : `${pool.label} 池：你的份额已用 ${fmtPct(mine.quotaUsedPct)}`,
          body: share === 0
            ? `组长没有给你分配这个池的份额，在这个池里的任何用量都会被判为超额。${resetText(pool.weeklyResetAt, now)}${est}`
            : `你在这个池分到 ${fmtPct(share)} 的共享额度，本周期已占池 ${fmtPct(mine.memberPoolPct)}。${resetText(pool.weeklyResetAt, now)}${est}`,
        });
      }
    }

    // 共享周池剩余
    if (rules.poolRemaining.enabled && pool.available && pool.weeklyRemainingPct !== null) {
      const t = lowestAtMost(pool.weeklyRemainingPct, rules.poolRemaining.thresholds);
      if (t !== null) {
        const severest = rules.poolRemaining.thresholds[0];
        out.push({
          key: `poolRemaining:${pool.key}:${t}`,
          rule: 'poolRemaining',
          pool: pool.key,
          level: t === severest && rules.poolRemaining.thresholds.length > 1 ? 'danger' : 'warn',
          value: pool.weeklyRemainingPct,
          cycle: String(pool.weeklyResetAt ?? 'na'),
          title: `${pool.label} 共享周池仅剩 ${fmtPct(pool.weeklyRemainingPct)}`,
          body: `全家共用的周额度快用完了。${resetText(pool.weeklyResetAt, now)}`,
        });
      }
    }

    // 5 小时额度剩余
    if (rules.fiveHour.enabled && pool.available && pool.fiveHourRemainingPct !== null) {
      const t = lowestAtMost(pool.fiveHourRemainingPct, rules.fiveHour.thresholds);
      if (t !== null) {
        out.push({
          key: `fiveHour:${pool.key}:${t}`,
          rule: 'fiveHour',
          pool: pool.key,
          level: pool.fiveHourRemainingPct <= 0 ? 'danger' : 'warn',
          value: pool.fiveHourRemainingPct,
          cycle: String(pool.fiveHourResetAt ?? 'na'),
          title: `${pool.label} 5 小时额度仅剩 ${fmtPct(pool.fiveHourRemainingPct)}`,
          body: resetText(pool.fiveHourResetAt, now) || '短时额度接近用尽。',
        });
      }
    }
  }

  // 今日金额上限（只在"今天"视图里判断，避免周/周期上限与日上限混淆）
  if (rules.dailyCap.enabled && me && view.board.period === 'today' && me.capUsd > 0 && me.capPct !== null) {
    const t = highestAtLeast(me.capPct, rules.dailyCap.thresholds);
    if (t !== null) {
      out.push({
        key: `dailyCap:${t}`,
        rule: 'dailyCap',
        pool: null,
        level: t >= 100 ? 'danger' : 'warn',
        value: me.capPct,
        cycle: view.board.fromDate || 'na',
        title: `今日用量已达上限的 ${fmtPct(me.capPct)}`,
        body: `今天已用 ${fmtUsd(me.usedUsd)}，每日上限 ${fmtUsd(me.capUsd)}。`,
      });
    }
  }

  // 被锁定
  if (rules.lock.enabled && me?.lock?.locked) {
    const pools = me.lock.lockedPools.length ? `（锁定：${me.lock.lockedPools.join('、')}）` : '';
    const until = me.lock.until ? `，${fmtDuration(me.lock.until - now)}后解除` : '';
    out.push({
      key: 'lock',
      rule: 'lock',
      pool: null,
      level: 'danger',
      value: null,
      cycle: String(me.lock.lockedAt ?? 'na'),
      title: '你的家庭组账号已被锁定',
      body: `${me.lock.reason || '超出约定份额'}${pools}${until}`,
    });
  }

  const rank = { danger: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// 一次性事件：周池重置。state.lastResetAt 记录上次看到的重置时间。
export function detectResets(view, settings, state, now = Date.now()) {
  const events = [];
  state.lastResetAt = state.lastResetAt || {};
  for (const pool of view?.pools || []) {
    const cur = pool.weeklyResetAt;
    if (!cur) continue;
    const prev = state.lastResetAt[pool.key];
    if (settings.rules.reset.enabled && prev && cur !== prev && prev <= now + 60_000) {
      events.push({
        key: `reset:${pool.key}`,
        rule: 'reset',
        pool: pool.key,
        level: 'info',
        value: pool.weeklyRemainingPct,
        cycle: String(cur),
        title: `${pool.label} 周池已重置`,
        body: `当前剩余 ${fmtPct(pool.weeklyRemainingPct)}，下次${resetText(cur, now)}。`,
      });
    }
    state.lastResetAt[pool.key] = cur;
  }
  return events;
}

export function pickNotifications(conditions, state) {
  const sent = state.sent || {};
  return conditions.filter((c) => sent[c.key] !== c.cycle);
}

export function markSent(state, items, now = Date.now()) {
  state.sent = state.sent || {};
  for (const c of items) state.sent[c.key] = c.cycle;
  // 控制体积：只保留最近 200 个 key
  const keys = Object.keys(state.sent);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete state.sent[k];
  state.log = [
    ...items.map((c) => ({ at: now, level: c.level, title: c.title, body: c.body })),
    ...(state.log || []),
  ].slice(0, 30);
}

// 多条同时触发时合并成一条系统通知，避免刷屏。
export function composeToasts(items) {
  if (items.length <= 2) return items.map((c) => ({ title: c.title, body: c.body }));
  return [
    {
      title: `家庭组用量：${items.length} 条提醒`,
      body: items.map((c) => `• ${c.title}`).join('\n'),
    },
  ];
}
