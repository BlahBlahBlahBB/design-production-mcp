import * as fs from 'fs/promises';
import { rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string | null = null;

const BOM = '\uFEFF';

export async function ensureTmpDir(): Promise<void> {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'illustrator-mcp-'));
}

export function dispatchFiles(directory: string, transport: 'osascript' | 'powershell') {
  return {
    paramsPath: path.join(directory, 'params.json'),
    scriptPath: path.join(directory, 'script.jsx'),
    runnerPath: path.join(directory, transport === 'powershell' ? 'run.ps1' : 'run.scpt'),
    resultPath: path.join(directory, 'result.final'),
  };
}

export async function writeParams(paramsPath: string, params: unknown): Promise<void> {
  await fs.writeFile(paramsPath, JSON.stringify(params ?? {}), { encoding: 'utf8', mode: 0o600 });
}

export async function writeJsx(scriptPath: string, jsxCode: string): Promise<void> {
  await fs.writeFile(scriptPath, BOM + jsxCode, { encoding: 'utf8', mode: 0o600 });
}

/** macOS 用 AppleScript 生成 */
export async function writeAppleScript(
  scptPath: string,
  scriptPath: string,
  options?: { activate?: boolean; appPath?: string },
): Promise<void> {
  const escaped = scriptPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const activateLine = options?.activate ? '\n  activate' : '';
  const jsxLine = `  do javascript of file "${escaped}"`;

  let script: string;
  if (options?.appPath) {
    // AppleScript expects an app name or bundle id here, not a POSIX bundle
    // path. A path string makes the generated script fail to compile before
    // Illustrator is reached. Stable and Beta have separate bundle IDs.
    script = [
      `tell application id "com.adobe.illustrator"${activateLine}`,
      jsxLine,
      'end tell',
    ].join('\n');
  } else {
    // デフォルト: 通常の接続
    script = [
      `tell application "Adobe Illustrator"${activateLine}`,
      jsxLine,
      'end tell',
    ].join('\n');
  }

  await fs.writeFile(scptPath, script, { encoding: 'utf8', mode: 0o600 });
}

/** Windows 用 PowerShell スクリプト生成 */
export async function writePowerShellScript(
  ps1Path: string,
  scriptPath: string,
  options?: { activate?: boolean; appPath?: string },
): Promise<void> {
  // ExtendScript の File() はスラッシュ区切りを要求
  const jsxPathForward = scriptPath.replace(/\\/g, '/');
  const jsxPathEscaped = jsxPathForward.replace(/'/g, "\\'");

  // appPath 指定時: 起動済みイラレがなければ指定バージョンを起動
  // COM はバージョン別 ProgID がないため、複数バージョン同時起動時の切り替えは不可
  const launchLines = options?.appPath
    ? [
      '  # 起動済みの Illustrator があればそちらを優先',
      '  if (-not (Get-Process -Name "Illustrator" -ErrorAction SilentlyContinue)) {',
      `    Start-Process "${options.appPath.replace(/"/g, '`"')}"`,
      '    Start-Sleep -Seconds 5',
      '  }',
    ]
    : [];

  // Illustrator 2026+ では COM の Visible プロパティが read-only のため、
  // フォアグラウンド化には WScript.Shell の AppActivate を使う
  const activateLines = options?.activate
    ? [
      '  try {',
      '    $wsh = New-Object -ComObject "WScript.Shell"',
      '    $wsh.AppActivate("Adobe Illustrator") | Out-Null',
      '  } catch {}',
    ]
    : [];

  const lines = [
    'try {',
    ...launchLines,
    '  $ai = New-Object -ComObject "Illustrator.Application" -ErrorAction Stop',
    ...activateLines,
    `  $ai.DoJavaScript("$.evalFile(new File('${jsxPathEscaped}'))")`,
    '} catch {',
    '  Write-Error "Illustrator COM automation failed: $_"',
    '  exit 1',
    '}',
  ];
  await fs.writeFile(ps1Path, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
}

export function cleanupTmpDirSync(): void {
  if (!tmpDir) return;
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    console.warn('Failed to clean up temp directory:', tmpDir, e);
  }
}
