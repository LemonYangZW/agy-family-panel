// Antigravity sidecar 入口：由宿主启动，`sidecar_sdk` 由宿主的 ESM 解析器提供。
import { SidecarApp, Response } from 'sidecar_sdk';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from './lib/config.mjs';
import { createNotifier } from './lib/notify.mjs';
import { buildRoutes } from './lib/routes.mjs';
import { createService } from './lib/service.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const service = createService({ dataDir: resolveDataDir(), notifier: createNotifier() });

const app = new SidecarApp();
for (const r of buildRoutes(service, Response, join(here, 'web'))) {
  if (r.kind === 'page') app.page(r.path, r.handler);
  else app.api(r.path, r.handler, r.method);
}

await app.run();
service.start();

const shutdown = () => {
  service.stop();
  app.close().finally(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
