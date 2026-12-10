(() => {
  'use strict';

  const PERIODS = [['today', '今天'], ['7d', '7 天'], ['cycle', '本周期']];
  const POOL_SHORT = { gemini: 'Gemini', thirdParty: 'Claude' };
  const STATUS = { ok: ['正常', 'ok'], warn: ['预警', 'warn'], over: ['超额', 'danger'], pending: ['待同步', 'muted'], limited: ['受限', 'danger'] };
  const RULES = [
    ['myQuota', '我的份额已用 ≥', '%'],
    ['poolRemaining', '共享周池剩余 ≤', '%'],
    ['fiveHour', '5 小时额度剩余 ≤', '%'],
    ['dailyCap', '今日金额达上限 ≥', '%'],
    ['lock', '账号被锁定时提醒', null],
    ['reset', '周池重置时提醒', null],
  ];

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

  // ---------- 工具 ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const pct = (v) => (isNum(v) ? `${Math.round(v * 10) / 10}%` : '—');
  const usd = (v) => (isNum(v) ? `$${v >= 100 ? v.toFixed(0) : v.toFixed(2)}` : '—');
  const clamp = (v) => Math.max(0, Math.min(100, isNum(v) ? v : 0));
  function dur(ms) {
    if (!isNum(ms)) return '';
    if (ms <= 60000) return '即将';
    const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    if (d) return `${d}天${h ? h + '小时' : ''}`;
    if (h) return `${h}小时${mm ? mm + '分' : ''}`;
    return `${mm}分钟`;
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
  const statusLv = (s) => (STATUS[s] ? STATUS[s][1] : 'muted');
  const statusTag = (s) => (STATUS[s] ? `<span class="tag lv-${STATUS[s][1]}">${STATUS[s][0]}</span>` : '');
  const remainLv = (v) => (!isNum(v) ? 'muted' : v > 30 ? 'ok' : v > 10 ? 'warn' : 'danger');
  const usedLv = (v, warn = 80) => (!isNum(v) ? 'muted' : v > 100 ? 'danger' : v >= warn ? 'warn' : 'ok');
  const bar = (v, lv, thin) => `<div class="bar${thin ? ' thin' : ''}"><i class="lv-${lv}" style="width:${clamp(v)}%"></i></div>`;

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
      data = { ...(data || {}), ok: false, error: { code: 'panel', message: `面板后台不可用：${e.message || e}` } };
    }
    busy = false;
    render();
  }

  // ---------- 渲染 ----------
  function renderChrome() {
    $('periods').innerHTML = PERIODS.map(([p, label]) =>
      `<button data-period="${p}" class="${p === period ? 'on' : ''}">${label}</button>`).join('');
    $('refresh').innerHTML = busy ? '<span class="spin">⟳</span>' : '⟳';
    $('refresh').disabled = busy;
  }

  function render() {
    renderChrome();
    const v = data?.view;
    $('board-title').textContent = v?.board?.title ? `${v.board.title}` : '家庭用量';
    $('updated').textContent = data?.fetchedAt ? `更新于 ${ago(data.fetchedAt)}${v?.board?.planTier ? ' · ' + v.board.planTier : ''}` : '';
    updateTabTitle();

    const parts = [];
    if (data?.error) {
      if (v && data.error.transient) {
        // 有旧数据且只是瞬时错误：轻提示，不打断阅读
        parts.push(`<div class="stale small">⟳ 刷新失败，显示的是 ${ago(data.fetchedAt)}的数据（${esc(data.error.message)}），稍后会自动重试</div>`);
      } else {
        parts.push(`<div class="alert lv-danger err"><b>${esc(data.error.message)}</b>${v ? '<span>下面显示的是上一次成功获取的数据。</span>' : ''}</div>`);
      }
    }
    if (data?.alerts?.length) {
      parts.push(`<div class="alerts">${data.alerts.map((a) =>
        `<div class="alert lv-${a.level}"><b>${esc(a.title)}</b><span>${esc(a.body)}</span></div>`).join('')}</div>`);
    }
    if (!v) {
      parts.push(`<div class="empty muted">${data ? '暂无数据' : '加载中…'}</div>`);
      $('main').innerHTML = parts.join('');
      return;
    }
    parts.push(renderPools(v), renderMe(v), renderMembers(v), renderFooter(v));
    $('main').innerHTML = parts.join('');
  }

  function renderPools(v) {
    const cards = v.pools.filter((p) => p.available).map((p) => {
      const lv = remainLv(p.weeklyRemainingPct);
      const five = isNum(p.fiveHourRemainingPct)
        ? `<div class="row small"><span class="muted">5 小时</span><span><span class="lv-${remainLv(p.fiveHourRemainingPct)} num">剩 ${pct(p.fiveHourRemainingPct)}</span> <span class="muted">${resetIn(p.fiveHourResetAt)}</span></span></div>${bar(p.fiveHourRemainingPct, remainLv(p.fiveHourRemainingPct), true)}`
        : '';
      const pending = p.pending && isNum(p.coveredMembers) ? `<span class="tag lv-muted" title="部分成员尚未同步，分摊为估算">已同步 ${p.coveredMembers}/${p.memberCount}</span>` : '';
      return `<div>
        <div class="row"><b>${esc(p.label)}</b>${pending}</div>
        <div class="row"><span class="big lv-${lv}">${pct(p.weeklyRemainingPct)}</span><span class="muted small">周池剩余 · ${resetIn(p.weeklyResetAt)}</span></div>
        ${bar(p.weeklyRemainingPct, lv)}
        ${five}
      </div>`;
    });
    if (!cards.length) return '';
    return `<section class="card"><h3><span>共享额度池</span></h3><div class="grid2">${cards.join('')}</div></section>`;
  }

  function renderMe(v) {
    const me = v.me;
    if (!me) return `<section class="card"><h3><span>我</span></h3><div class="muted">在看板成员中没有找到本机绑定的成员。</div></section>`;
    const warn = isNum(v.board.warnPct) ? v.board.warnPct : 80;
    const pools = v.pools.filter((p) => p.available && me.pools[p.key]).map((p) => {
      const mp = me.pools[p.key];
      const lv = mp.status ? statusLv(mp.status) : usedLv(mp.quotaUsedPct, warn);
      return `<div>
        <div class="row"><span>${esc(p.label)}</span><span><span class="big lv-${lv}">${pct(mp.quotaUsedPct)}</span> ${statusTag(mp.status)}</span></div>
        ${bar(mp.quotaUsedPct, lv)}
        <div class="small muted">份额 ${pct(me.quotaPct)} · 已占池 ${pct(mp.memberPoolPct)}${mp.provisional ? ' · 估算' : ''}</div>
      </div>`;
    });
    const periodLabel = PERIODS.find(([p]) => p === period)?.[1] || '';
    const cap = isNum(me.capUsd) && me.capUsd > 0
      ? `<div style="margin-top:10px">
          <div class="row"><span>${periodLabel}金额</span><span class="num"><b class="lv-${usedLv(me.capPct, warn)}">${usd(me.usedUsd)}</b> <span class="muted">/ ${usd(me.capUsd)} 上限</span></span></div>
          ${bar(me.capPct, usedLv(me.capPct, warn), true)}
        </div>`
      : `<div class="row" style="margin-top:8px"><span>${periodLabel}金额</span><b class="num">${usd(me.usedUsd)}</b></div>`;
    const lock = me.lock?.locked
      ? `<div class="alert lv-danger" style="margin-bottom:8px"><b>已锁定${me.lock.lockedPools.length ? '：' + esc(me.lock.lockedPools.join('、')) : ''}</b><span>${esc(me.lock.reason || '')}${isNum(me.lock.until) ? ' · ' + dur(me.lock.until - Date.now()) + '后解除' : ''}</span></div>`
      : '';
    return `<section class="card">
      <h3><span>我 · ${esc(me.name)}</span><span>${statusTag(me.quotaStatus)}</span></h3>
      ${lock}
      ${pools.length ? `<div class="grid2">${pools.join('')}</div>` : `<div class="row"><span>份额已用</span><b class="lv-${usedLv(me.quotaUsedPct, warn)}">${pct(me.quotaUsedPct)}</b></div>`}
      ${cap}
    </section>`;
  }

  function renderMembers(v) {
    if (!v.members.length) return '';
    const warn = isNum(v.board.warnPct) ? v.board.warnPct : 80;
    const sorted = [...v.members].sort((a, b) => (b.usedUsd || 0) - (a.usedUsd || 0));
    const rows = sorted.map((m) => {
      const chips = v.pools.filter((p) => p.available && m.pools[p.key]).map((p) => {
        const mp = m.pools[p.key];
        const lv = mp.status ? statusLv(mp.status) : usedLv(mp.quotaUsedPct, warn);
        const long = POOL_SHORT[p.key] || esc(p.label);
        return `<span class="tag lv-${lv}" title="${esc(p.label)} 份额已用"><span class="chip-l">${long}</span><span class="chip-s">${long.charAt(0)}</span> ${pct(mp.quotaUsedPct)}</span>`;
      }).join('');
      return `<tr class="${m.isMe ? 'me' : ''}">
        <td><div class="who"><span class="dot" style="background:${esc(m.color || 'var(--muted-fg)')}"></span><span class="name" title="${esc(m.name)}">${esc(m.name)}${m.isMe ? '（我）' : ''}</span>${m.role === 'manager' ? '<span class="tag lv-muted">组长</span>' : ''}<span class="${m.online ? 'online' : 'offline'}" title="${m.online ? '在线' : '离线'}${m.lastSeenAt ? ' · ' + ago(m.lastSeenAt) : ''}"></span></div></td>
        <td class="r num">${usd(m.usedUsd)}</td>
        <td class="r num muted hide-narrow">${pct(m.sharePct)}</td>
        <td class="r"><div class="chips">${chips || statusTag(m.quotaStatus)}</div></td>
      </tr>`;
    }).join('');
    const s = v.summary;
    return `<section class="card">
      <h3><span>成员</span><span class="num">合计 ${usd(s.totalUsd)}${isNum(s.onlineCount) ? ` · 在线 ${s.onlineCount}/${s.memberCount}` : ''}</span></h3>
      <table class="members"><thead><tr><th>成员</th><th class="r">金额</th><th class="r hide-narrow">占比</th><th class="r">份额已用</th></tr></thead><tbody>${rows}</tbody></table>
    </section>`;
  }

  function renderFooter(v) {
    const next = data?.nextTickAt ? `下次检查 ${clock(data.nextTickAt)}` : '';
    return `<footer><span>${v.board.url ? `<a href="${esc(v.board.url)}" target="_blank" rel="noopener noreferrer">打开完整看板 ↗</a>` : ''}</span><span>${next}${v.board.serverVersion ? ' · 服务端 v' + esc(v.board.serverVersion) : ''}</span></footer>`;
  }

  function updateTabTitle() {
    const alerts = data?.alerts || [];
    let title = null;
    if (alerts.length) {
      const worst = alerts[0];
      const icon = worst.level === 'danger' ? '⛔' : '⚠';
      title = `${icon} 家庭用量${alerts.length > 1 ? ` (${alerts.length})` : ''}`;
    }
    if (title === lastTitle) return;
    lastTitle = title;
    try { window.sidecar?.ui?.setTabTitle?.(title); } catch { /* host without tab title */ }
    document.title = title || '家庭用量';
  }

  // ---------- 设置 ----------
  function renderSettings() {
    const s = data?.settings;
    const el = $('settings');
    if (!s) { el.innerHTML = '<div class="card muted">设置尚未加载</div>'; return; }
    const rows = RULES.map(([key, label, unit]) => {
      const r = s.rules[key];
      const input = unit
        ? `<input type="text" data-th="${key}" value="${esc(r.thresholds.join(', '))}" title="多个阈值用逗号分隔">`
        : '<span></span>';
      return `<label class="set-row"><input type="checkbox" data-en="${key}" ${r.enabled ? 'checked' : ''}><span>${label}${unit ? ` <span class="muted small">(${unit})</span>` : ''}</span>${input}</label>`;
    }).join('');
    const polls = [60, 180, 300, 600, 1800].map((n) => `<option value="${n}" ${s.pollSeconds === n ? 'selected' : ''}>${n < 60 ? n + ' 秒' : n / 60 + ' 分钟'}</option>`).join('');
    const log = (data.log || []).slice(0, 10).map((l) =>
      `<li><span class="lv-${l.level === 'info' ? 'muted' : l.level}">●</span> ${esc(l.title)} <span class="muted">· ${new Date(l.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></li>`).join('');
    el.innerHTML = `<div class="card">
      <h3><span>提醒设置</span><span class="muted">每个额度周期、每档阈值只提醒一次</span></h3>
      ${rows}
      <div class="set-foot">
        <label><input type="checkbox" id="sys-notify" ${s.systemNotify ? 'checked' : ''}> 系统通知</label>
        <label>检查间隔 <select id="poll">${polls}</select></label>
        <span style="flex:1"></span>
        <button id="test-notify">测试通知</button>
        <button id="save" class="primary">保存</button>
      </div>
      <div id="set-msg" class="small muted"></div>
      ${log ? `<h3 style="margin-top:10px"><span>最近的提醒</span></h3><ul class="log">${log}</ul>` : ''}
    </div>`;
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
    const msg = $('set-msg');
    try {
      const r = await call('/api/settings', { method: 'POST', body: JSON.stringify({ settings: patch }) });
      data = { ...data, settings: r.settings, alerts: r.alerts };
      render();
      renderSettings();
      $('set-msg').textContent = '已保存';
    } catch (e) {
      msg.textContent = `保存失败：${e.message || e}`;
    }
  }

  async function testNotify() {
    const msg = $('set-msg');
    msg.textContent = '发送中…';
    try {
      const r = await call('/api/test-notify', { method: 'POST', body: '{}' });
      msg.textContent = r.ok ? '已发送，请留意系统通知' : `发送失败：${r.error}`;
    } catch (e) {
      msg.textContent = `发送失败：${e.message || e}`;
    }
  }

  // ---------- 事件 ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.period && t.dataset.period !== period) {
      period = t.dataset.period;
      store.set('afp.period', period);
      load(false);
    } else if (t.id === 'refresh') {
      load(true);
    } else if (t.id === 'gear') {
      const el = $('settings');
      el.hidden = !el.hidden;
      if (!el.hidden) renderSettings();
    } else if (t.id === 'save') {
      saveSettings();
    } else if (t.id === 'test-notify') {
      testNotify();
    }
  });

  renderChrome();
  load(false);
  setInterval(() => load(false), 60000);
  // 倒计时等相对时间每 30 秒重绘一次（不请求后台）
  setInterval(() => { if (!busy && data) render(); }, 30000);
})();
