// 本地预览：不依赖 Antigravity，直接用浏览器打开面板。
// 用法：node scripts/dev.mjs [--port 5799] [--no-notify] [--demo]
//   --demo       使用虚构演示数据（不需要加入家庭组，不联网）
//   --no-notify  系统通知只打印到控制台
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNotifier } from '../sidecars/panel/lib/notify.mjs';
import { buildRoutes } from '../sidecars/panel/lib/routes.mjs';
import { createService } from '../sidecars/panel/lib/service.mjs';
import { demoBoard } from './demo-board.mjs';

class Response {
  constructor(body, { contentType = 'text/plain', status = 200, headers } = {}) {
    Object.assign(this, { body, contentType, status, headers });
  }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const pi = args.indexOf('--port');
const port = pi >= 0 ? Number(args[pi + 1]) : 5799;
const demo = args.includes('--demo');
const notifier = args.includes('--no-notify') || demo
  ? { notify: async (t, b) => (console.log(`[notify] ${t} — ${b}`), { ok: true }) }
  : createNotifier();

const opts = { dataDir: process.env.AGY_PANEL_DATA_DIR || join(root, '.data', demo ? 'demo' : 'live'), notifier };
if (demo) {
  const tmp = mkdtempSync(join(tmpdir(), 'afp-demo-'));
  const emailHash = createHash('sha256').update('xiaoming@example.com').digest('hex');
  opts.clientPath = join(tmp, 'client.json');
  writeFileSync(opts.clientPath, JSON.stringify({
    version: 2,
    activeId: 'primary',
    memberships: [{ id: 'primary', url: 'https://family.example.com', token: 'demo', memberId: 'demo_me', expectedEmailHash: emailHash }],
  }));
  opts.readAccount = () => ({ emailHash, maskedEmail: 'xi***@example.com', source: 'demo' });
  opts.fetchImpl = async (url) => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    text: async () => JSON.stringify(demoBoard(new URL(url).searchParams.get('period') || 'today')),
  });
}

const service = createService(opts);
const routes = buildRoutes(service, Response, join(root, 'sidecars', 'panel', 'web'));
const pages = new Map(routes.filter((r) => r.kind === 'page').map((r) => [r.path, r.handler]));
const apis = new Map(routes.filter((r) => r.kind === 'api').map((r) => [`${r.method} ${r.path}`, r.handler]));

function send(res, out) {
  if (out instanceof Response) {
    res.writeHead(out.status || 200, { 'Content-Type': out.contentType, ...out.headers });
    res.end(out.body);
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  }
}

// 模拟宿主 preload.js：把主题变量写到 :root（?theme=dark 切深色）。数值只用于本地预览。
const THEMES = {
  light: { '--background': '#f7f7f8', '--foreground': '#1d1f21', '--secondary-foreground': '#3d4348', '--muted-foreground': '#5d676f', '--placeholder': '#9da5ab', '--primary': '#1a73e8', '--primary-foreground': '#ffffff', '--error': '#cb3d3d' },
  dark: { '--background': '#1b1c1e', '--foreground': '#e3e4e6', '--secondary-foreground': '#c4c7cc', '--muted-foreground': '#959aa1', '--placeholder': '#6b7077', '--primary': '#7cacf8', '--primary-foreground': '#0b1a33', '--error': '#f28b82' },
};
const PRELOAD = `(() => {
  const t = ${JSON.stringify(THEMES)}[new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light'];
  for (const [k, v] of Object.entries(t)) document.documentElement.style.setProperty(k, v);
})();`;

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      return res.end(PRELOAD);
    }
    if (req.method === 'GET' && pages.has(url.pathname)) return send(res, await pages.get(url.pathname)());
    const handler = apis.get(`${req.method} ${url.pathname}`);
    if (!handler) {
      res.writeHead(404);
      return res.end('Not found');
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = Object.fromEntries(url.searchParams);
    if (body) Object.assign(data, JSON.parse(body));
    send(res, await handler(data));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`预览${demo ? '（演示数据）' : ''}：http://127.0.0.1:${port}/`);
  service.start();
});
