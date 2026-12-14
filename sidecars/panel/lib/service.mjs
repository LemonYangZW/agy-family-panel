// 后台服务：定时拉取看板 → 计算提醒 → 去重后发系统通知；同时为面板提供数据。
// 每次拉取前按 Antigravity 当前登录的账号选择家庭组；切换到另一个组时清空缓存与周池重置记录。
import { join } from 'node:path';
import { buildView, fetchBoard, PanelError } from './board.mjs';
import { composeToasts, detectResets, evaluateAlerts, markSent, pickNotifications } from './alerts.mjs';
import { clientConfigPath, mergeSettings, normalizeSettings, PERIODS } from './config.mjs';
import { readActiveAccount, readMemberships, resolveMembership } from './membership.mjs';
import { readJson, writeJson } from './store.mjs';

const UI_CACHE_MS = 60_000;

export function createService({
  dataDir,
  notifier,
  clientPath = clientConfigPath(),
  readAccount = readActiveAccount,
  fetchImpl = globalThis.fetch,
  sleep,
  now = () => Date.now(),
  log = (...a) => console.log('[agy-family-panel]', ...a),
}) {
  const settingsPath = join(dataDir, 'settings.json');
  const statePath = join(dataDir, 'alert-state.json');
  let settings = normalizeSettings(readJson(settingsPath, {}));
  const state = readJson(statePath, { sent: {}, lastResetAt: {}, log: [] });

  const cache = new Map(); // period -> { at, view, error }
  const inflight = new Map();
  let activeAlerts = [];
  let lastTickAt = null;
  let timer = null;
  let stopped = false;

  const fmtDetail = (d) => (d ? ` ${JSON.stringify(d)}` : '');

  // 选出当前账号对应的家庭组。组变了：其他时段的缓存属于旧组，周池重置记录也不能跨组比较。
  async function selectGroup() {
    const groups = await readMemberships(clientPath);
    const account = readAccount({ now: now() });
    const { membership, match } = resolveMembership(groups, account?.emailHash);
    const groupKey = `${membership.id}|${membership.url}`;
    if (state.groupKey !== groupKey) {
      if (state.groupKey) log(`family group switched (account match: ${match})`);
      cache.clear();
      activeAlerts = [];
      state.groupKey = groupKey;
      state.lastResetAt = {};
    }
    return {
      cfg: membership,
      account: { match, maskedEmail: account?.maskedEmail || '', groupCount: groups.memberships.length },
    };
  }

  async function load(period) {
    if (inflight.has(period)) return inflight.get(period);
    const p = (async () => {
      try {
        const { cfg, account } = await selectGroup();
        const board = await fetchBoard(cfg, period, {
          fetchImpl,
          ...(sleep ? { sleep } : {}),
          onRetry: (err, attempt) => log(`fetch ${period} attempt ${attempt} failed, retrying: [${err.code}] ${err.message}${fmtDetail(err.detail)}`),
        });
        const entry = { at: now(), view: buildView(board, cfg, now(), account), error: null };
        cache.set(period, entry);
        return entry;
      } catch (err) {
        const prev = cache.get(period);
        const error = err instanceof PanelError
          ? { code: err.code, message: err.message, transient: Boolean(err.transient) }
          : { code: 'internal', message: String(err?.message || err), transient: false };
        log(`fetch ${period} failed${err?.attempts ? ` after ${err.attempts} attempt(s)` : ''}: [${error.code}] ${error.message}${fmtDetail(err?.detail)}`);
        const entry = { at: now(), view: prev?.view || null, error };
        cache.set(period, entry);
        return entry;
      } finally {
        inflight.delete(period);
      }
    })();
    inflight.set(period, p);
    return p;
  }

  async function tick() {
    const entry = await load('today');
    lastTickAt = now();
    if (!entry.view) return; // 失败原因已在 load() 中记录
    activeAlerts = evaluateAlerts(entry.view, settings, now());
    const events = detectResets(entry.view, settings, state, now());
    const fresh = [...pickNotifications(activeAlerts, state), ...events];
    if (fresh.length) {
      markSent(state, fresh, now());
      if (settings.systemNotify) {
        for (const t of composeToasts(fresh)) {
          const r = await notifier.notify(t.title, t.body);
          if (!r.ok) log('notify failed:', r.error);
        }
      }
      log(`sent ${fresh.length} alert(s):`, fresh.map((c) => c.key).join(', '));
    }
    writeJson(statePath, state);
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await tick();
      } catch (err) {
        log('tick crashed:', err?.stack || err);
      }
      schedule();
    }, settings.pollSeconds * 1000);
  }

  function snapshot(period, entry) {
    return {
      ok: !entry.error,
      period,
      error: entry.error,
      fetchedAt: entry.view?.fetchedAt ?? null,
      view: entry.view,
      alerts: activeAlerts,
      settings,
      log: state.log || [],
      lastTickAt,
      nextTickAt: lastTickAt ? lastTickAt + settings.pollSeconds * 1000 : null,
    };
  }

  const validPeriod = (p) => (PERIODS.includes(p) ? p : 'today');

  return {
    async start() {
      try {
        await tick();
      } catch (err) {
        log('first tick crashed:', err?.stack || err);
      }
      schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    async getState(period) {
      const p = validPeriod(period);
      let entry = cache.get(p);
      if (!entry || now() - entry.at > UI_CACHE_MS) entry = await load(p);
      return snapshot(p, entry);
    },
    async refresh(period) {
      const p = validPeriod(period);
      if (p === 'today') await tick();
      const entry = p === 'today' ? cache.get('today') : await load(p);
      return snapshot(p, entry);
    },
    updateSettings(patch) {
      const prevPoll = settings.pollSeconds;
      settings = mergeSettings(settings, patch);
      writeJson(settingsPath, settings);
      if (settings.pollSeconds !== prevPoll && !stopped) {
        clearTimeout(timer);
        schedule();
      }
      // 规则变化后立即重新计算横幅（不重复发通知，去重状态不变）
      const today = cache.get('today');
      if (today?.view) activeAlerts = evaluateAlerts(today.view, settings, now());
      return { ok: true, settings, alerts: activeAlerts };
    },
    async testNotify() {
      const r = await notifier.notify('agy-family 用量提醒（测试）', '如果你看到这条通知，系统通知工作正常。');
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    },
    // 供测试使用
    _tick: tick,
    _state: state,
  };
}
