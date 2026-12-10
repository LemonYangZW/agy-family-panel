// 系统通知：Windows 用 PowerShell 5.1 + WinRT Toast；macOS 用 osascript；Linux 用 notify-send。
// 标题/正文通过环境变量传入，不拼进命令行，避免注入。
import { execFile } from 'node:child_process';

const WIN_TOAST = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$t = [Security.SecurityElement]::Escape($env:AFP_TITLE)
$b = [Security.SecurityElement]::Escape($env:AFP_BODY)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text><text placement='attribution'>agy-family</text></binding></visual></toast>")
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;

function run(file, args, env) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 15000, env: { ...process.env, ...env } }, (err, _out, stderr) => {
      resolve(err ? { ok: false, error: String(stderr || err.message).trim().slice(0, 300) } : { ok: true });
    });
  });
}

export function createNotifier({ platform = process.platform } = {}) {
  return {
    async notify(title, body) {
      const env = { AFP_TITLE: String(title).slice(0, 200), AFP_BODY: String(body).slice(0, 600) };
      if (platform === 'win32') {
        const encoded = Buffer.from(WIN_TOAST, 'utf16le').toString('base64');
        return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], env);
      }
      if (platform === 'darwin') {
        const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run';
        return run('osascript', ['-e', script, env.AFP_TITLE, env.AFP_BODY], {});
      }
      return run('notify-send', ['--app-name=agy-family', env.AFP_TITLE, env.AFP_BODY], {});
    },
  };
}
