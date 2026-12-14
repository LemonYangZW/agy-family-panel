(() => {
  'use strict';

  const PERIODS = [['today', '今天'], ['7d', '7 天'], ['cycle', '本周期']];
  const POOL_SHORT = { gemini: 'Gemini', thirdParty: 'Claude' };
  const STATUS = { ok: ['正常', ''], warn: ['预警', 'warn'], over: ['超额', 'danger'], pending: ['待同步', ''], limited: ['受限', 'danger'] };
  const RULES = [
    ['myQuota', '我的份额已用', '≥', '%'],
    ['poolRemaining', '共享周池剩余', '≤', '%'],
    ['fiveHour', '5 小时额度剩余', '≤', '%'],
    ['dailyCap', '今日金额达到上限', '≥', '%'],
    ['lock', '账号被锁定', null, null],
    ['reset', '周池重置', null, null],
  ];
  const ICON_EXT = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5h-3v9h9v-3"/><path d="M9.5 3h3.5v3.5M13 3 7.5 8.5"/></svg>';
  const ICON_LOCK = '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* sandboxed */ } },
  };

  let period = store.get('afp.period', 'today');
  if (!PERIODS.some(([p]) => p === period)) period = 'today';
  let data = null;
  let busy = false;
  let lastTitle;
  let introPlayed = false;

  // ---------- 工具 ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const round1 = (v) => Math.round(v * 10) / 10;
  const pct = (v) => (isNum(v) ? `${round1(v)}%` : '—');
  const usd = (v) => (isNum(v) ? `$${v >= 100 ? v.toFixed(0) : v.toFixed(2)}` : '—');
  const clamp = (v) => Math.max(0, Math.min(100, isNum(v) ? v : 0));
  function dur(ms) {
    if (!isNum(ms)) return '';
    if (ms <= 60000) return '即将';
    const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    if (d) return `${d} 天${h ? ` ${h} 小时` : ''}`;
    if (h) return `${h} 小时${mm ? ` ${mm} 分` : ''}`;
    return `${mm} 分钟`;
  }
  function ago(ts) {
    if (!isNum(ts)) return '';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    return `${Math.floor(s / 86400)} 天前`;
  }
  const clock = (ts) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const resetIn = (at) => (isNum(at) ? `${dur(at - Date.now())}后重置` : '');
  const statusLv = (s) => (STATUS[s] ? STATUS[s][1] : '');
  const statusTag = (s) => (STATUS[s] && s !== 'ok' ? `<span class="tag ${STATUS[s][1]}">${STATUS[s][0]}</span>` : '');
  // 剩余类：越少越严重；已用类：越多越严重。正常时返回 ''，保持单色
  const remainLv = (v) => (!isNum(v) ? '' : v <= 5 ? 'danger' : v <= 20 ? 'warn' : '');
  const usedLv = (v, warn) => (!isNum(v) ? '' : v > 100 ? 'danger' : v >= warn ? 'warn' : '');
  const textLv = (lv) => (lv === 'danger' ? 't-bad' : lv === 'warn' ? 't-warn' : '');

  // 成员在某个池里的读数：不限量（只看占池）/ 未分配份额（0%）/ 普通份额。share 为旧版服务端的回退值。
  function poolCell(mp, share, warn) {
    const q = isNum(mp.quotaPct) ? mp.quotaPct : share;
    const lv = mp.status ? statusLv(mp.status) : usedLv(mp.quotaUsedPct, warn);
    if (mp.unlimited) return { text: '不限量', lv: 'muted', barVal: mp.memberPoolPct, note: `不判超额 · 已占池 ${pct(mp.memberPoolPct)}` };
    if (q === 0) return { text: '未分配', lv, barVal: mp.memberPoolPct, note: `未分配额度 · 已占池 ${pct(mp.memberPoolPct)}` };
    return { text: pct(mp.quotaUsedPct), lv, barVal: mp.quotaUsedPct, note: `份额 ${pct(q)} · 已占池 ${pct(mp.memberPoolPct)}` };
  }

  async function call(path, opts = {}) {
    const f = window.sidecar && typeof window.sidecar.fetch === 'function'
      ? window.sidecar.fetch
      : (u, o = {}) => fetch(u, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
    const res = await f(path, opts);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { throw new Error(text || `HTTP ${res.status}`); }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  // 与内置 Swarm 插件相同：按 --background 的亮度给 :root 标记明暗，让状态色跟着切换
  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const theme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
  }

  // ---------- 数据 ----------
  async function load(force) {
    if (busy) return;
    busy = true;
    renderChrome();
    try {
      data = force
        ? await call('/api/refresh', { method: 'POST', body: JSON.stringify({ period }) })
        : await call(`/api/state?period=${encodeURIComponent(period)}`);
    } catch (e) {
      data = { ...(data || {}), ok: false, error: { code: 'panel', message: `面板后台没有响应：${e.message || e}` } };
    }
    busy = false;
    render();
  }

  // ---------- 头部 ----------
  function renderChrome() {
    $('periods').innerHTML = PERIODS.map(([p, label]) =>
      `<button type="button" data-period="${p}" aria-pressed="${p === period}">${label}</button>`).join('');
    $('refresh').classList.toggle('spin', busy);
    $('refresh').disabled = busy;
  }

  function renderHeader(v) {
    $('board-title').textContent = v?.board?.title || '家庭用量';
    const acct = v?.account;
    $('meta').textContent = [acct?.maskedEmail, v?.board?.planTier].filter(Boolean).join(' · ');
    const live = $('live');
    const stale = Boolean(data?.error && v);
    live.hidden = !data?.fetchedAt;
    $('periods').hidden = !v;
    live.className = `live ${stale ? 'stale' : 'fresh'}`;
    $('live-label').textContent = data?.fetchedAt ? ago(data.fetchedAt) : '';
    live.title = stale ? `刷新失败：${data.error.message}` : data?.nextTickAt ? `下次检查 ${clock(data.nextTickAt)}` : '';
  }

  // ---------- 主体 ----------
  function render() {
    renderChrome();
    syncScheme();
    const v = data?.view;
    renderHeader(v);
    updateTabTitle();

    if (!v) {
      $('main').innerHTML = data ? renderEmpty(data.error) : $('main').innerHTML;
      return;
    }
    const parts = [renderNotices(v), renderPools(v), renderMe(v), renderMembers(v), renderFooter(v)];
    $('main').innerHTML = parts.join('');
    introPlayed = true;
  }

  const EMPTY = {
    not_joined: ['这台电脑还没加入家庭组', '在终端运行 <code>agy-family join "&lt;邀请链接&gt;"</code>，加入后这里会自动显示用量。'],
    auth: ['看板不再接受这台电脑', '可能已被移出家庭组，或邀请已失效。向组长要一个新的邀请链接，重新运行 <code>agy-family join</code>。'],
    bad_config: ['读不了 agy-family 的配置', null],
  };
  function renderEmpty(error) {
    const [title, hint] = EMPTY[error?.code] || [error ? '连不上家庭组看板' : '暂无数据', null];
    const body = hint || esc(error?.message || '看板还没有返回数据。');
    return `<div class="empty">
      <img src="/logo.svg" alt="">
      <p class="empty-title">${title}</p>
      <p class="empty-body">${body}</p>
      <button type="button" class="ghost-btn filled" data-act="retry">重试</button>
    </div>`;
  }

  function renderNotices(v) {
    const out = [];
    const acct = v.account;
    if (data.error && data.error.transient) {
      out.push(`<p class="stale-line">刷新失败，下面是 ${ago(data.fetchedAt)}的数据，稍后会自动重试。（${esc(data.error.message)}）</p>`);
    } else if (data.error) {
      out.push(`<div class="notice danger"><b>${esc(data.error.message)}</b><span>下面是上一次成功获取的数据。</span></div>`);
    }
    if (acct?.match === 'mismatch') {
      out.push(`<div class="notice info"><b>当前账号不属于已加入的家庭组</b><span>${acct.maskedEmail ? esc(acct.maskedEmail) + ' 的' : '这个账号的'}用量不计入家庭组。下面是「${esc(v.board.title)}」的数据，切回家庭组账号后会自动切换。</span></div>`);
    } else if (acct?.match === 'unknown' && acct.groupCount > 1) {
      out.push(`<p class="stale-line">没能识别 Antigravity 当前登录的账号，显示的是默认家庭组。</p>`);
    }
    for (const a of data.alerts || []) {
      out.push(`<div class="notice ${a.level}"><b>${esc(a.title)}</b><span>${esc(a.body)}</span></div>`);
    }
    if (!out.length) return '';
    const lines = out.filter((h) => h.startsWith('<p'));
    const cards = out.filter((h) => !h.startsWith('<p'));
    return lines.join('') + (cards.length ? `<div class="notices">${cards.join('')}</div>` : '');
  }

  // 分账条：一个周池 = 一根条，按成员切段。你 = primary，其他成员 = 灰，未归属 = 斜纹，空白 = 剩余。
  function ledger(v, pool) {
    const rows = v.members
      .map((m) => ({ m, p: m.pools[pool.key]?.memberPoolPct }))
      .filter((x) => isNum(x.p) && x.p > 0)
      .sort((a, b) => (b.m.isMe - a.m.isMe) || (b.p - a.p));
    const consumed = isNum(pool.weeklyRemainingPct) ? clamp(100 - pool.weeklyRemainingPct) : rows.reduce((s, x) => s + x.p, 0);
    const segs = [];
    let used = 0;
    let mine = 0;
    for (const { m, p } of rows) {
      const w = Math.min(p, 100 - used);
      if (w <= 0) break;
      used += w;
      if (m.isMe) mine = p;
      segs.push(`<i class="${m.isMe ? 'me' : ''}" style="width:${w}%;--i:${segs.length}" title="${esc(m.name)}${m.isMe ? '（我）' : ''} 占池 ${pct(p)}"></i>`);
    }
    const unattributed = Math.min(Math.max(0, consumed - used), 100 - used);
    if (unattributed >= 0.5) segs.push(`<i class="gap" style="width:${unattributed}%;--i:${segs.length}" title="尚未归属到成员 ${pct(unattributed)}"></i>`);
    const label = `你占池 ${pct(mine)}，其他成员 ${pct(used - mine)}，剩余 ${pct(pool.weeklyRemainingPct)}`;
    return `<div class="ledger${introPlayed ? '' : ' intro'}" role="img" aria-label="${label}">${segs.join('')}</div>`;
  }

  function renderPools(v) {
    const pools = v.pools.filter((p) => p.available);
    if (!pools.length) return '';
    const unlimited = (key) => v.members.some((m) => m.pools[key]?.unlimited);
    const items = pools.map((p) => {
      // "不限量"只是不判成员超额；共享池本身照样会用完，所以剩余照常上色
      const lv = remainLv(p.weeklyRemainingPct);
      const [whole, frac] = isNum(p.weeklyRemainingPct) ? String(round1(p.weeklyRemainingPct)).split('.') : ['—'];
      const five = isNum(p.fiveHourRemainingPct)
        ? `<span class="five">5 小时 <span class="micro"><i class="${remainLv(p.fiveHourRemainingPct)}" style="width:${clamp(p.fiveHourRemainingPct)}%"></i></span><span class="num ${textLv(remainLv(p.fiveHourRemainingPct))}">剩 ${pct(p.fiveHourRemainingPct)}</span></span>`
        : '';
      const tags = [
        unlimited(p.key) ? '<span class="tag">不限量</span>' : '',
        p.pending && isNum(p.coveredMembers) ? `<span class="tag" title="部分成员尚未同步，分摊为估算">已同步 ${p.coveredMembers}/${p.memberCount}</span>` : '',
      ].join('');
      return `<div class="pool">
        <div class="pool-h">
          <span class="pool-name">${esc(p.label)}</span>${tags}
          <span class="pool-left"><span class="pool-pct ${textLv(lv)}">${whole}${frac ? `<small>.${frac}%</small>` : isNum(p.weeklyRemainingPct) ? '<small>%</small>' : ''}</span><span class="pool-unit">剩余</span></span>
        </div>
        ${ledger(v, p)}
        <div class="pool-f"><span>${resetIn(p.weeklyResetAt) || '重置时间未知'}</span>${five}</div>
      </div>`;
    });
    return `<section class="sec">
      <h2 class="sec-h">共享周池</h2>
      <div class="pools">${items.join('')}</div>
      <div class="legend"><span><i class="me"></i>你</span><span><i></i>其他成员</span><span><i class="left"></i>剩余</span></div>
    </section>`;
  }

  function renderMe(v) {
    const me = v.me;
    if (!me) {
      return `<section class="sec"><h2 class="sec-h">我</h2><p class="empty-body">看板成员里没有这台电脑绑定的成员。如果刚被重新邀请，请重新运行 <code>agy-family join</code>。</p></section>`;
    }
    const warn = isNum(v.board.warnPct) ? v.board.warnPct : 80;
    const rows = v.pools.filter((p) => p.available && me.pools[p.key]).map((p) => {
      const mp = me.pools[p.key];
      const c = poolCell(mp, me.quotaPct, warn);
      return `<div class="mine">
        <span class="mine-l" title="${esc(p.label)}">${POOL_SHORT[p.key] || esc(p.label)}</span>
        <div class="meter"><i class="${c.lv}" style="width:${clamp(c.barVal)}%"></i></div>
        <span class="mine-v num ${textLv(c.lv)}">${c.text}</span>
        <span class="mine-n">${c.note}${mp.provisional ? ' · 估算' : ''}</span>
      </div>`;
    });
    if (!rows.length) {
      const lv = usedLv(me.quotaUsedPct, warn);
      rows.push(`<div class="mine"><span class="mine-l">份额已用</span><div class="meter"><i class="${lv}" style="width:${clamp(me.quotaUsedPct)}%"></i></div><span class="mine-v num ${textLv(lv)}">${pct(me.quotaUsedPct)}</span></div>`);
    }
    const periodLabel = PERIODS.find(([p]) => p === period)?.[1] || '';
    const capLv = usedLv(me.capPct, warn);
    const cap = isNum(me.capUsd) && me.capUsd > 0
      ? `<div class="mine"><span class="mine-l">${periodLabel}金额</span><div class="meter"><i class="${capLv}" style="width:${clamp(me.capPct)}%"></i></div><span class="mine-v num ${textLv(capLv)}">${usd(me.usedUsd)}</span><span class="mine-n">上限 ${usd(me.capUsd)}</span></div>`
      : `<div class="mine"><span class="mine-l">${periodLabel}金额</span><span></span><span class="mine-v num">${usd(me.usedUsd)}</span></div>`;
    const lock = me.lock?.locked
      ? `<div class="lock">${ICON_LOCK}<div><b>已锁定${me.lock.lockedPools.length ? '：' + esc(me.lock.lockedPools.join('、')) : ''}</b>${esc(me.lock.reason || '')}${isNum(me.lock.until) ? ` · ${dur(me.lock.until - Date.now())}后解除` : ''}</div></div>`
      : '';
    return `<section class="sec">
      <h2 class="sec-h">我 · ${esc(me.name)} ${statusTag(me.quotaStatus)}</h2>
      ${lock}
      <div class="me-grid">${rows.join('')}</div>
      <div style="margin-top:12px">${cap}</div>
    </section>`;
  }

  function renderMembers(v) {
    if (!v.members.length) return '';
    const warn = isNum(v.board.warnPct) ? v.board.warnPct : 80;
    const sorted = [...v.members].sort((a, b) => (b.usedUsd || 0) - (a.usedUsd || 0));
    const rows = sorted.map((m) => {
      const pools = v.pools.filter((p) => p.available && m.pools[p.key]).map((p) => {
        const c = poolCell(m.pools[p.key], m.quotaPct, warn);
        return `<span title="${esc(p.label)}：${esc(c.note)}">${POOL_SHORT[p.key] || esc(p.label)} <b class="num ${c.lv}">${c.text}</b></span>`;
      }).join('');
      const seen = m.online ? '在线' : m.lastSeenAt ? `离线 · ${ago(m.lastSeenAt)}活跃` : '离线';
      return `<li class="mem">
        <span class="dot${m.online ? ' on' : ''}" title="${seen}"></span>
        <span class="mem-who"><span class="mem-name" title="${esc(m.name)}">${esc(m.name)}</span>${m.isMe ? '<span class="tag you">我</span>' : ''}${m.role === 'manager' ? '<span class="tag">组长</span>' : ''}</span>
        <span class="mem-usd num">${usd(m.usedUsd)}<span class="mem-share">${pct(m.sharePct)}</span></span>
        ${pools ? `<span class="mem-pools">${pools}</span>` : ''}
      </li>`;
    }).join('');
    const s = v.summary;
    return `<section class="sec">
      <h2 class="sec-h">成员<span class="aux num">合计 ${usd(s.totalUsd)}${isNum(s.onlineCount) ? ` · 在线 ${s.onlineCount}/${s.memberCount}` : ''}</span></h2>
      <ul class="members">${rows}</ul>
    </section>`;
  }

  function renderFooter(v) {
    const right = [data?.nextTickAt ? `下次检查 ${clock(data.nextTickAt)}` : '', v.board.serverVersion ? `服务端 v${esc(v.board.serverVersion)}` : ''].filter(Boolean).join(' · ');
    return `<footer class="ft">
      <span>${v.board.url ? `<a href="${esc(v.board.url)}" target="_blank" rel="noopener noreferrer">打开完整看板 ${ICON_EXT}</a>` : ''}</span>
      <span class="num">${right}</span>
    </footer>`;
  }

  function updateTabTitle() {
    const alerts = data?.alerts || [];
    let title = null;
    if (alerts.length) {
      const icon = alerts[0].level === 'danger' ? '⛔' : '⚠';
      title = `${icon} 家庭用量${alerts.length > 1 ? ` (${alerts.length})` : ''}`;
    }
    if (title === lastTitle) return;
    lastTitle = title;
    try { window.sidecar?.ui?.setTabTitle?.(title); } catch { /* host without tab title */ }
    document.title = title || '家庭用量';
  }

  // ---------- 设置 ----------
  const sw = (attrs, checked) => `<span class="switch"><input type="checkbox" ${attrs} ${checked ? 'checked' : ''}><span class="switch-track"></span></span>`;

  function renderSettings() {
    const s = data?.settings;
    const el = $('settings');
    if (!s) { el.innerHTML = '<p class="set-msg">设置还没加载，请稍后再打开。</p>'; return; }
    const rows = RULES.map(([key, label, op, unit]) => {
      const r = s.rules[key];
      const input = unit
        ? `<input type="text" class="num" data-th="${key}" value="${esc(r.thresholds.join(', '))}" aria-label="${label}阈值（%）" ${r.enabled ? '' : 'disabled'}>`
        : '<span></span>';
      return `<label class="set-row">${sw(`data-en="${key}"`, r.enabled)}<span>${label}${op ? ` ${op}` : '时提醒'}</span>${input}</label>`;
    }).join('');
    const polls = [60, 180, 300, 600, 1800].map((n) => `<option value="${n}" ${s.pollSeconds === n ? 'selected' : ''}>每 ${n / 60} 分钟</option>`).join('');
    const log = (data.log || []).slice(0, 10).map((l) =>
      `<li class="${l.level === 'info' ? '' : l.level}"><span>${esc(l.title)}</span><time>${new Date(l.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></li>`).join('');
    el.innerHTML = `
      <h2 class="sec-h">提醒<span class="aux">每个额度周期、每档阈值只提醒一次</span></h2>
      <p class="set-msg" style="margin:-6px 0 4px">阈值单位是 %，可以填多个，用逗号分隔。</p>
      ${rows}
      <div class="set-foot">
        <label>${sw('id="sys-notify"', s.systemNotify)}系统通知</label>
        <label>检查 <select id="poll" aria-label="检查间隔">${polls}</select></label>
        <span class="grow"></span>
        <button type="button" class="ghost-btn" data-act="test-notify">发送测试通知</button>
        <button type="button" class="primary-btn" data-act="save">保存</button>
      </div>
      <p id="set-msg" class="set-msg" role="status"></p>
      ${log ? `<h2 class="sec-h" style="margin-top:8px">最近的提醒</h2><ul class="set-log">${log}</ul>` : ''}`;
  }

  async function saveSettings() {
    const el = $('settings');
    const rules = {};
    for (const [key] of RULES) {
      rules[key] = { enabled: el.querySelector(`[data-en="${key}"]`).checked };
      const th = el.querySelector(`[data-th="${key}"]`);
      if (th) rules[key].thresholds = th.value;
    }
    const patch = { rules, systemNotify: $('sys-notify').checked, pollSeconds: Number($('poll').value) };
    try {
      const r = await call('/api/settings', { method: 'POST', body: JSON.stringify({ settings: patch }) });
      data = { ...data, settings: r.settings, alerts: r.alerts };
      render();
      renderSettings();
      $('set-msg').textContent = '已保存';
    } catch (e) {
      $('set-msg').textContent = `没有保存：${e.message || e}`;
    }
  }

  async function testNotify() {
    const msg = $('set-msg');
    msg.textContent = '正在发送…';
    try {
      const r = await call('/api/test-notify', { method: 'POST', body: '{}' });
      msg.textContent = r.ok ? '已发送，请留意系统通知' : `没有发出去：${r.error}`;
    } catch (e) {
      msg.textContent = `没有发出去：${e.message || e}`;
    }
  }

  function toggleSettings() {
    const el = $('settings');
    el.hidden = !el.hidden;
    $('gear').setAttribute('aria-expanded', String(!el.hidden));
    if (!el.hidden) renderSettings();
  }

  // ---------- 事件 ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.period && t.dataset.period !== period) {
      period = t.dataset.period;
      store.set('afp.period', period);
      load(false);
    } else if (t.id === 'refresh' || t.dataset.act === 'retry') {
      load(true);
    } else if (t.id === 'gear') {
      toggleSettings();
    } else if (t.dataset.act === 'save') {
      saveSettings();
    } else if (t.dataset.act === 'test-notify') {
      testNotify();
    }
  });
  // 关掉某条规则时，阈值输入框同步变灰
  document.addEventListener('change', (e) => {
    const key = e.target.dataset?.en;
    const th = key && $('settings').querySelector(`[data-th="${key}"]`);
    if (th) th.disabled = !e.target.checked;
  });

  // 宿主切换主题时 preload.js 会改 :root 的 style
  new MutationObserver(syncScheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  syncScheme();
  renderChrome();
  load(false);
  setInterval(() => load(false), 60000);
  // 倒计时等相对时间每 30 秒重绘一次（不请求后台）
  setInterval(() => { if (!busy && data) render(); }, 30000);
})();
