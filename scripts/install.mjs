// 把插件文件复制到 ~/.gemini/config/plugins/agy-family-panel/（不改 config.json）。
// 适用于"仓库克隆在别处"的情况；直接把仓库克隆进插件目录时无需运行本脚本。
// 用法：node scripts/install.mjs [--uninstall] [--target <dir>]
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR_NAME = 'agy-family-panel';
// 只复制运行所需的文件，开发用的 scripts/、test/ 不进插件目录
const PLUGIN_FILES = ['plugin.json', 'README.md', 'LICENSE', 'assets', 'sidecars'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ti = args.indexOf('--target');
const target = ti >= 0 ? resolve(args[ti + 1]) : join(homedir(), '.gemini', 'config', 'plugins', DIR_NAME);

function ownedByUs(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).name === DIR_NAME;
  } catch {
    return false;
  }
}

if (existsSync(target) && realpathSync(target) === realpathSync(root)) {
  console.log(`✓ 仓库本身就在插件目录 ${target}，无需复制。更新请在该目录运行 git pull。`);
  process.exit(0);
}
if (existsSync(target) && !ownedByUs(target)) {
  console.error(`✗ ${target} 已存在且不是本插件，拒绝覆盖。`);
  process.exit(1);
}

if (args.includes('--uninstall')) {
  if (!existsSync(target)) {
    console.log('未安装，无需卸载。');
    process.exit(0);
  }
  try {
    rmSync(target, { recursive: true, force: true });
  } catch (err) {
    // Windows 上 sidecar 运行中时，其工作目录无法删除
    console.error(`✗ 删除失败（${err.code || err.message}）：插件可能正在运行。请先在 Customizations 中停用或卸载「家庭组用量」。`);
    process.exit(1);
  }
  console.log(`✓ 已删除 ${target}`);
  console.log('  提醒设置与去重记录保存在插件数据目录中，未删除。');
  process.exit(0);
}

// 覆盖式复制，不先删除目标目录：sidecar 运行中时（Windows）其工作目录不能删除，
// 先删后拷可能留下残缺的插件。
const version = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).version;
mkdirSync(target, { recursive: true });
for (const name of PLUGIN_FILES) {
  if (existsSync(join(root, name))) cpSync(join(root, name), join(target, name), { recursive: true, force: true });
}
console.log(`✓ 已安装 agy-family-panel v${version} -> ${target}`);
console.log('  首次安装：在 Antigravity 的 Customizations → Installed 中确认「家庭组用量」已启用。');
console.log('  升级：在同一页面把插件 关→开 一次，让 sidecar 重新加载代码。');
