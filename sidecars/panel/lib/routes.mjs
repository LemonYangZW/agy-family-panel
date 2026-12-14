// 路由定义：sidecar（sidecar_sdk）和本地开发服务器（scripts/dev.mjs）共用。
// GET 请求不需要 sidecar token；POST 由 SDK 校验 X-Sidecar-Token（前端用 window.sidecar.fetch 自动附带）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function buildRoutes(service, Response, webDir) {
  const serve = (path, contentType) => () =>
    new Response(readFileSync(path, 'utf8'), { contentType, headers: { 'Cache-Control': 'no-cache' } });
  const file = (name, contentType) => serve(join(webDir, name), contentType);
  const html = file('index.html', 'text/html; charset=utf-8');

  return [
    { kind: 'page', path: '/', handler: html },
    { kind: 'page', path: '/full', handler: html },
    { kind: 'api', method: 'GET', path: '/app.js', handler: file('app.js', 'application/javascript; charset=utf-8') },
    { kind: 'api', method: 'GET', path: '/styles.css', handler: file('styles.css', 'text/css; charset=utf-8') },
    // 插件 logo 在 assets/ 下（plugin.json 引用），空态页面复用同一个文件
    { kind: 'api', method: 'GET', path: '/logo.svg', handler: serve(join(webDir, '..', '..', '..', 'assets', 'logo.svg'), 'image/svg+xml') },
    { kind: 'api', method: 'GET', path: '/api/state', handler: (d) => service.getState(d.period) },
    { kind: 'api', method: 'POST', path: '/api/refresh', handler: (d) => service.refresh(d.period) },
    { kind: 'api', method: 'POST', path: '/api/settings', handler: (d) => service.updateSettings(d.settings || {}) },
    { kind: 'api', method: 'POST', path: '/api/test-notify', handler: () => service.testNotify() },
  ];
}
