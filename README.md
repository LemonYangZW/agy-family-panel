# 家庭组用量 · agy-family-panel

这是一个 [Antigravity](https://antigravity.google/) 桌面版插件，在侧边面板里显示 [agy-family](https://github.com/xy-tuoren/agy-family) 家庭组的用量。用量越过阈值时，它会弹出系统通知提醒你。

<p>
  <img src="docs/panel-dark.png" alt="侧边面板（深色主题）" width="300">
  <img src="docs/panel-wide.png" alt="宽屏视图（浅色主题）" width="520">
</p>

> 截图为虚构的演示数据。

## 功能

- **共享周池**：显示 Gemini 和 Claude / GPT 两个周池的剩余百分比、重置倒计时和主号的 5 小时额度。每个池画成一根成员分账条：你的那段是蓝色，其他成员是灰色，空白是剩余。
- **我**：显示你在每个池里的份额已用比例和占池比例、当前时段的金额和上限，以及是否被锁定。
- **成员**：显示每位成员的金额、占比、各池份额已用比例和在线状态。
- 可以切换"今天"、"7 天"、"本周期"三种时段。
- **多家庭组**（agy-family 0.7+）：本机加入了多个家庭组时，按 Antigravity 当前登录的 Google 账号自动显示对应家庭组的用量，切换账号后自动切换。当前账号不属于任何已加入的家庭组时，面板会提示"用量不计入家庭组"，并显示默认家庭组的数据。
- **用量提醒**：后台定时检查，面板没打开时也会检查。达到阈值后会在三个地方提醒你：系统通知、面板顶部的横幅、面板标签页标题上的 ⚠ 或 ⛔。

| 提醒规则 | 默认阈值 |
|---|---|
| 我的份额已用 ≥ | 80%、100% |
| 共享周池剩余 ≤ | 20%、5% |
| 5 小时额度剩余 ≤ | 10% |
| 今日金额达上限 ≥ | 80%、100% |
| 账号被锁定 | 开 |
| 周池重置 | 开 |

在同一个额度周期里，每档阈值只提醒一次。阈值、开关和检查间隔都可以在面板右上角的 ⚙ 里修改。

## 前提条件

- 已安装 Antigravity 桌面版（2.x，支持插件和 sidecar）。
- Node.js 20 或以上，并且在 `PATH` 中可以找到。agy-family 本身要求 Node 22.13 以上，装了 agy-family 一般就满足。
- 本机已经用 agy-family **加入了家庭组**，也就是存在 `~/.config/agy-family/client.json`：
  ```bash
  npm i -g agy-family
  agy-family join "<家庭组长发给你的邀请链接>"
  ```

## 安装

### 让 AI 助手帮你装（推荐）

把下面这句话发给 Antigravity 里的 AI 助手，或者其他能执行命令的 AI 助手：

> 请按照 https://github.com/LemonYangZW/agy-family-panel 的 README 中「给 AI 助手的安装说明」，帮我安装这个 Antigravity 插件。

### 手动安装

```bash
# macOS / Linux
git clone --depth 1 https://github.com/LemonYangZW/agy-family-panel.git ~/.gemini/config/plugins/agy-family-panel
```

```powershell
# Windows PowerShell
git clone --depth 1 https://github.com/LemonYangZW/agy-family-panel.git "$env:USERPROFILE\.gemini\config\plugins\agy-family-panel"
```

装好后插件默认是启用的。打开 Antigravity，到 **Customizations → Installed** 确认"家庭组用量"已开启。然后可以从侧边面板的 **`+`** 菜单打开"家庭用量"，或者从左侧 **Plugins** 菜单打开宽屏视图。

**更新**：在插件目录里运行 `git pull`，然后在 Customizations 页面把插件关掉再打开一次。

**卸载**：在 Customizations 页面卸载，或者直接删除插件目录。

---

## 给 AI 助手的安装说明

> 本节写给代替用户执行安装的 AI 助手。请按顺序执行，任何一步不满足条件就停下，并向用户说明原因。

### 约束（必须遵守）

1. 插件目录名必须是 **`agy-family-panel`**，路径为：
   - macOS / Linux：`~/.gemini/config/plugins/agy-family-panel/`
   - Windows：`%USERPROFILE%\.gemini\config\plugins\agy-family-panel\`
2. **不要编辑 `~/.gemini/config/config.json`**，也不要调用 Antigravity 语言服务器的写操作 RPC，例如 `JetboxWriteState`、`InstallCustomization`。启用、停用、卸载都通过下面第 4 步给用户的链接，由用户在界面上操作。
3. **不要读取、打印或转述 `~/.config/agy-family/client.json` 的内容**，里面有成员 token。只检查这个文件是否存在。
4. 不要修改用户现有的 agy-family 配置，也不要替用户运行 `agy-family join`。

### 第 1 步：检查前提条件

```bash
node -v                                                   # 需要 v20 及以上
test -f ~/.config/agy-family/client.json && echo joined   # 只检查是否存在，不读取内容
ls ~/.gemini/config/plugins/                               # 确认插件根目录存在
```

```powershell
node -v
Test-Path "$env:USERPROFILE\.config\agy-family\client.json"
Get-ChildItem "$env:USERPROFILE\.gemini\config\plugins"
```

- Node 不存在或版本低于 20：告诉用户先安装 Node.js 20+，然后停止。
- `client.json` 不存在：告诉用户需要先运行 `npm i -g agy-family` 和 `agy-family join "<邀请链接>"` 加入家庭组，然后停止。
- `~/.gemini/config/plugins/` 不存在：说明桌面版可能没装或者从没运行过。这时可以创建这个目录，但要提醒用户确认已安装 Antigravity 桌面版。
- 目标目录 `agy-family-panel` **已经存在**：读取其中的 `plugin.json`。
  - 如果 `"name"` 是 `agy-family-panel`，说明已经装过，改走下面的"更新"流程。
  - 否则停止，并询问用户如何处理，不要覆盖。

### 第 2 步：安装

有 git 时：

```bash
git clone --depth 1 https://github.com/LemonYangZW/agy-family-panel.git ~/.gemini/config/plugins/agy-family-panel
```

```powershell
git clone --depth 1 https://github.com/LemonYangZW/agy-family-panel.git "$env:USERPROFILE\.gemini\config\plugins\agy-family-panel"
```

没有 git 时，下载 zip 包。解压后的顶层目录名是 `agy-family-panel-main`，需要改名为 `agy-family-panel`：

```bash
cd /tmp && curl -fsSL -o afp.zip https://github.com/LemonYangZW/agy-family-panel/archive/refs/heads/main.zip
unzip -q afp.zip && mv agy-family-panel-main ~/.gemini/config/plugins/agy-family-panel && rm afp.zip
```

```powershell
$zip = Join-Path $env:TEMP "afp.zip"; $tmp = Join-Path $env:TEMP "afp-extract"
Invoke-WebRequest https://github.com/LemonYangZW/agy-family-panel/archive/refs/heads/main.zip -OutFile $zip
Expand-Archive $zip -DestinationPath $tmp -Force
Move-Item (Join-Path $tmp "agy-family-panel-main") "$env:USERPROFILE\.gemini\config\plugins\agy-family-panel"
Remove-Item $zip, $tmp -Recurse -Force
```

### 第 3 步：验证

1. 下面两个文件必须**直接**位于插件目录里，不能多嵌套一层：
   - `agy-family-panel/plugin.json`
   - `agy-family-panel/sidecars/panel/sidecar.json`

   用 zip 安装时最常见的错误就是多了一层目录。
2. 可选：在插件目录运行 `node --test "test/*.test.mjs"`，所有测试应该通过。测试不联网，也不读取用户配置。
3. 如果你运行在 Antigravity 里面，可以按内置的 `plugin` skill 重新列出已安装插件，确认清单里有 `agy-family-panel`。

### 第 4 步：告诉用户

把以下内容告诉用户（在 Antigravity 中，下面的链接会显示成可以点击的按钮）：

- 插件已经装好，默认处于启用状态。可以在这里查看或切换开关：[家庭组用量](customization://agy-family-panel)
- 打开面板：[家庭用量](sidecar://agy-family-panel/panel/)。也可以从侧边面板的 `+` 菜单，或左侧 Plugins 菜单打开。
- 启用后，后台会立刻检查一次。如果已经有越过阈值的项目，会马上弹出系统通知，这是正常的。
- 提醒阈值可以在面板右上角的 ⚙ 里修改。

### 更新

```bash
git -C ~/.gemini/config/plugins/agy-family-panel pull --ff-only
```

```powershell
git -C "$env:USERPROFILE\.gemini\config\plugins\agy-family-panel" pull --ff-only
```

zip 安装的用户：删掉旧目录，重新执行第 2 步。提醒设置保存在插件的数据目录里，不会丢失。

更新后，请用户在 [家庭组用量](customization://agy-family-panel) 页面把插件**关掉再打开**一次，让后台进程加载新代码。

### 卸载

把 [家庭组用量](customization://agy-family-panel) 链接给用户，让用户在界面上卸载。也可以在用户同意后，直接删除插件目录。

### 常见问题排查

| 现象 | 处理 |
|---|---|
| 面板显示"本机还没有加入家庭组" | 用户需要先运行 `agy-family join` |
| 面板显示"看板拒绝了本机的成员 token" | 成员可能已被移出家庭组，或者邀请已经失效。请用户向组长要新的邀请链接，重新 join |
| 面板显示"连接看板失败" | 检查网络和代理，确认浏览器能打开看板地址 |
| 没有弹出系统通知 | Windows：确认"设置 → 系统 → 通知"里允许 **Windows PowerShell** 发通知，并且没有开启勿扰或专注助手。可以在面板 ⚙ 里点"测试通知"验证 |
| 面板空白或一直加载 | 在 Customizations 里把插件关掉再打开。日志在 `~/.gemini/antigravity/sidecar_data/` 下与 `agy-family-panel` 相关目录的 `logs/` 中 |

---

## 隐私

- 插件用本机 `client.json` 里的成员 token，**只读**请求你所在家庭组的看板 API（`GET /api/board`）。它不会修改 agy-family 的任何配置和同步状态。
- token 只在本机的后台进程里使用。交给面板页面的数据都过滤过，不包含 token、IP 和设备信息，也不包含其他成员的邮箱。
- 为了选出当前账号对应的家庭组，插件会只读 Antigravity 桌面版的登录记录（`app_storage.json`）和 agy-family 的 `active-account.json`。邮箱只在本机做 SHA-256 比对，面板上只显示打码后的当前账号，例如 `al***@gmail.com`。
- 除了你家庭组自己的看板地址，插件不连接任何其他服务器，也没有统计或遥测。

## 开发

```
plugin.json                  插件清单
sidecars/panel/
├── sidecar.json             has_web_ui；AUX_PANE（/）和 SIDEBAR（/full）两个视图
├── main.mjs                 入口，使用 Antigravity 提供的 sidecar_sdk
├── lib/                     数据获取与过滤、提醒规则、系统通知、定时服务
└── web/                     面板前端（原生 JS，颜色跟随宿主主题）
scripts/dev.mjs              脱离 Antigravity 在浏览器里预览
scripts/install.mjs          从别处的克隆复制到插件目录
test/                        node:test 测试
```

```bash
npm test                              # 运行测试
node scripts/dev.mjs --demo           # 用演示数据预览：http://127.0.0.1:5799/（加 ?theme=dark 看深色，/full 看宽屏）
node scripts/dev.mjs --no-notify      # 用本机真实看板数据预览，通知只打印到控制台
node scripts/install.mjs              # 把当前代码复制到 ~/.gemini/config/plugins/agy-family-panel/
```

没有第三方依赖。

## 许可证

[MIT](LICENSE)
