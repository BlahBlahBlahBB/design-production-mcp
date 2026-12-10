import { productDocumentAssertion } from '../../../../mcp/product-document.js';
import { currentDocumentBinding, documentRuntimeKey, DOCUMENT_IDENTITY_JSX } from '../tools/document-identity.js';
import { randomUUID } from 'node:crypto';
import type { ExecFileException } from 'child_process';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  dispatchFiles,
  writeParams,
  writeJsx,
  writeAppleScript,
  writePowerShellScript,
} from './file-transport.js';

import { drainNativeExecutions, executeNative, publishJsx, type Dispatch } from '../../../../executor/native-execution.js';

// Illustrator はシングルスレッド — JSX 実行を直列化
let serializedExecution: Promise<void> = Promise.resolve();
function jsxLimit<T>(operation: () => Promise<T>): Promise<T> {
  const scheduled = serializedExecution.then(operation, operation);
  serializedExecution = scheduled.then(() => undefined, () => undefined);
  return scheduled;
}

// 実行中の JSX を追跡（グレースフルシャットダウン用）
let pendingCount = 0;
let pendingResolvers: Array<() => void> = [];

// ─── トランスポート選択 ───────────────────────────────────────────────────────
//
//  ILLUSTRATOR_MCP_TRANSPORT=osascript → macOS AppleScript (macOS 強制)
//  未設定:
//    darwin  → osascript
//    win32   → PowerShell COM
//
export type Transport = 'osascript' | 'powershell';

export function resolveTransport(
  platform: string = process.platform,
  envVar: string | undefined = process.env['ILLUSTRATOR_MCP_TRANSPORT'],
): Transport {
  if (envVar === 'osascript') return 'osascript';
  if (envVar === 'powershell') return 'powershell';
  if (platform === 'darwin') return 'osascript';
  if (platform === 'win32') return 'powershell';
  throw new Error(`Unsupported platform: ${platform}. Only macOS and Windows are supported.`);
}

// 遅延初期化: テスト環境 (Linux CI) ではモジュール読み込み時に throw しないようにする
let _transport: Transport | null = null;
function getTransport(): Transport {
  if (!_transport) _transport = resolveTransport();
  return _transport;
}

// ─── アプリパス解決 ─────────────────────────────────────────────────────────
//
//  会話で set_illustrator_version ツールを使ってバージョンを指定すると、
//  そのセッション中は指定バージョンの Illustrator に接続する。
//  未指定時は、見つかった最新の Stable 2022–2026 を想定する。
//
//  macOS AppleEvent targets one shared Stable bundle id; appPath cannot identify
//  two simultaneously running Stable instances. Windows COM has the same
//  single-instance routing limitation. Never target Illustrator Beta.
//

/**
 * バージョン番号（例: "2025"）からアプリのフルパスを解決する。
 */
export function resolveVersionToPath(
  version: string,
  platform: string = process.platform,
): string {
  if (platform === 'darwin') {
    return `/Applications/Adobe Illustrator ${version}/Adobe Illustrator.app`;
  }
  if (platform === 'win32') {
    return `C:\\Program Files\\Adobe\\Adobe Illustrator ${version}\\Support Files\\Contents\\Windows\\Illustrator.exe`;
  }
  throw new Error(`Unsupported platform: ${platform}`);
}

/** Find an installed Stable target without assuming that 2026 is present. */
export function resolveDefaultStableAppPath(
  platform: string = process.platform,
  appRoot: string = '/Applications',
): string | undefined {
  if (platform !== 'darwin') return undefined;
  for (const year of [2026, 2025, 2024, 2023, 2022]) {
    const candidate = path.join(appRoot, `Adobe Illustrator ${year}`, 'Adobe Illustrator.app');
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

// Session routing hint. With a single Stable installation, Illustrator's shared
// bundle id resolves naturally; multiple running versions cannot be guaranteed.
const DEFAULT_STABLE_APP_PATH = resolveDefaultStableAppPath();
let _sessionAppPath: string | undefined = DEFAULT_STABLE_APP_PATH;

/**
 * セッションのアプリパスを設定する。
 * version が指定された場合はパスに変換、undefined で解除。
 */
export function setAppVersion(version: string | undefined, platform?: string): void {
  _sessionAppPath = version ? resolveVersionToPath(version, platform) : DEFAULT_STABLE_APP_PATH;
}

/**
 * セッションのアプリパスを取得する。
 */
export function getAppPath(): string | undefined {
  return _sessionAppPath;
}

/**
 * 現在設定されているバージョン情報を返す（ステータス表示用）。
 */
export function getAppVersion(): string | undefined {
  if (!_sessionAppPath) return undefined;
  const match = _sessionAppPath.match(/Illustrator (\d{4})/);
  return match ? match[1] : undefined;
}

/**
 * 実行中の JSX がすべて完了するまで待機する（シャットダウン用）
 */
export async function waitForPendingExecutions(): Promise<void> {
  if (pendingCount !== 0) await new Promise<void>(resolve => pendingResolvers.push(resolve));
  await drainNativeExecutions();
}

// ESM (dist/executor/jsx-runner.js) → ../jsx/helpers/common.jsx
// CJS bundle (dist/bundle.cjs)     → ./jsx/helpers/common.jsx
const __dir = path.dirname(fileURLToPath(import.meta.url));
const _esmCandidate = path.resolve(__dir, '../jsx/helpers/common.jsx');
const _cjsCandidate = path.resolve(__dir, 'jsx/helpers/common.jsx');
const JSX_HELPERS_PATH = existsSync(_esmCandidate) ? _esmCandidate : _cjsCandidate;

// helpers ファイルをメモリにキャッシュ（毎回のディスク読み込みを排除）
let _helpersCache: string | null = null;
async function getHelpers(): Promise<string> {
  if (!_helpersCache) {
    _helpersCache = await fs.readFile(JSX_HELPERS_PATH, 'utf-8');
  }
  return _helpersCache;
}

// タイムアウト設定（ms）
const TIMEOUT_NORMAL = 30_000;
const TIMEOUT_HEAVY = 60_000;

export interface JsxResult {
  error?: boolean;
  message?: string;
  line?: number;
  [key: string]: unknown;
}

/**
 * osascript / PowerShell COM 用 JSX ビルダー（ファイルベース I/O）
 */
async function buildJsx(toolScript: string, d: Dispatch, paramsPath: string, resultPath: string, business: boolean): Promise<string> {
  const helpers = await getHelpers();
  const binding = currentDocumentBinding();
  const selector = binding?.stageToken ? { ...binding.target, document_token: binding.stageToken } : binding?.target;
  // Preserve a path caller's location contract while keeping its coordinate probe and write in the same opening.
  const pathStageToken = binding?.pinPathBetweenStages && !business && !selector?.document_token && !binding.objectReferences
    ? JSON.stringify(randomUUID() + '.0') : 'null';
  const targetLiteral = selector && JSON.stringify(selector).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const scopedScript = binding ? `
${DOCUMENT_IDENTITY_JSX}
var __dpmDocumentStart=(new Date()).getTime();
var __dpmObjectReferences=${JSON.stringify(binding.objectReferences?.handles ?? null)};
var __dpmReferenceSlot;
var __dpmDocumentCheck;
if (${binding.captureActive === true && !binding.stageToken}) {
  var __dpmDocs=dpmReadOpenedDocuments(), __dpmActive=app.activeDocument, __dpmFound=false;
  for(var di=0;di<__dpmDocs.length;di++) if(dpmSameDocument(__dpmDocs[di],__dpmActive)) __dpmFound=true;
  var __dpmSlot=__dpmFound ? dpmRememberOpenDocument(__dpmActive,dpmBacking(__dpmActive),${JSON.stringify(documentRuntimeKey)},${JSON.stringify(randomUUID()+'.0')}) : null;
  if(__dpmSlot) { __dpmDocumentStageToken=__dpmSlot.token; __dpmDocumentCheck={doc:__dpmActive}; }
  else __dpmDocumentCheck=dpmError("DPM_DOCUMENT_TARGET_UNAVAILABLE","Cannot retain snapshot document.");
} else __dpmDocumentCheck=dpmActiveDocumentCheck(${targetLiteral},${JSON.stringify(documentRuntimeKey)},${JSON.stringify(binding.objectReferences?.sourceToken ?? null)});
if (!__dpmDocumentCheck.error && ${pathStageToken}) {
  var __dpmStageSlot=dpmRememberOpenDocument(__dpmDocumentCheck.doc,dpmBacking(__dpmDocumentCheck.doc),${JSON.stringify(documentRuntimeKey)},${pathStageToken});
  if (__dpmStageSlot) __dpmDocumentStageToken=__dpmStageSlot.token;
  else __dpmDocumentCheck=dpmError("DPM_DOCUMENT_TARGET_UNAVAILABLE","Cannot retain the verified document between native stages.");
}
if (__dpmDocumentCheck.error) {
  __dpmPreflight=__dpmDocumentCheck;
  writeResultFile(RESULT_PATH,__dpmDocumentCheck);
} else {
  __dpmBoundDocument=__dpmDocumentCheck.doc;
  __dpmReferenceSlot=__dpmDocumentCheck.sourceSlot;
  __dpmDocumentProof={
    scope:${JSON.stringify((binding.target.document_token || binding.captureActive) ? "OPEN_INSTANCE" : "VERIFIED_PATH")},
    validated_in_native_stage:true,elapsed_ms:(new Date()).getTime()-__dpmDocumentStart
  };
  ${productDocumentAssertion()}
  ${toolScript}
}
` : productDocumentAssertion() + toolScript;
  return `(function() {
${helpers}
${publishJsx(d)}
var PARAMS_PATH = ${JSON.stringify(paramsPath)};
var RESULT_PATH = ${JSON.stringify(resultPath)};
var __dpmResult;
var __dpmPreflight;
var __dpmWrites = 0;
var __dpmDocumentProof;
var __dpmDocumentStageToken;
var __dpmBoundDocument;
function __dpmCaptureResult(value) {
  __dpmWrites++;
  if (__dpmDocumentProof && value && typeof value === "object" && !(value instanceof Array) && !value.error) {
    value.document_target_check=__dpmDocumentProof;
    if (__dpmDocumentStageToken) value.__dpmDocumentStageToken=__dpmDocumentStageToken;
  }
  __dpmResult = { encoded: jsonStringify(value), type: value === __dpmPreflight ? "preflight" : "returned" };
}
(function() {
${scopedScript}
})();
if (__dpmWrites !== 1) throw new Error("DPM_EXPECTED_ONE_FINAL_RESULT");
__dpmPublish(__dpmResult.type, __dpmResult.encoded);
})();`;
}

// ─── エラーメッセージ変換 ────────────────────────────────────────────────────

function parseOsascriptError(stderr: string): string {
  if (stderr.includes('Connection is invalid')) {
    return 'Illustrator is not running. Please launch Adobe Illustrator.';
  }
  if (stderr.includes('not allowed to send keystrokes') || stderr.includes('not allowed assistive access')) {
    return 'Automation permission denied. Please allow access in System Settings > Privacy & Security > Automation.';
  }
  return stderr;
}

function parsePowerShellError(stderr: string): string {
  if (stderr.includes('Cannot create ActiveX component') || stderr.includes('80080005') || stderr.includes('80040154')) {
    return 'Illustrator is not running or is not installed. Please launch Adobe Illustrator.';
  }
  return stderr;
}

export function getExecFailureMessage(
  error: ExecFileException,
  stderr: string,
  timeout: number,
  transport: Transport = 'osascript',
): string {
  if (error.code === 'ETIMEDOUT') {
    return `Script execution timed out after ${timeout}ms`;
  }
  if (error.killed) {
    return `Script execution was terminated${error.signal ? ` by signal ${error.signal}` : ''}`;
  }
  if (transport === 'powershell') return parsePowerShellError(stderr || error.message);
  return parseOsascriptError(stderr || error.message);
}

// ─── 各トランスポートの実行ロジック ─────────────────────────────────────────

function structuredResultError(result: JsxResult): Error {
  const parts: string[] = [];
  if (result.message) parts.push(result.message as string);
  if (result.line != null) parts.push(`(JSX line ${result.line})`);
  return new Error(parts.length > 0 ? parts.join(' ') : 'An unknown error occurred during JSX execution');
}

async function executeJsxRaw(
  jsxCode: string, params: unknown, timeout: number, activate: boolean, business: boolean,
): Promise<JsxResult> {
  const binding = currentDocumentBinding();
  if (binding?.rejected) throw new Error(binding.rejected);
  const transport = getTransport();
  const result = await executeNative(async dispatch => {
    const files = dispatchFiles(dispatch.directory, transport);
    await writeParams(files.paramsPath, params);
    await writeJsx(files.scriptPath, await buildJsx(jsxCode, dispatch, files.paramsPath, files.resultPath, business));
    const options = { activate, appPath: getAppPath() };
    if (transport === 'osascript') {
      await writeAppleScript(files.runnerPath, files.scriptPath, options);
      return { command: 'osascript', args: [files.runnerPath] };
    }
    await writePowerShellScript(files.runnerPath, files.scriptPath, options);
    return { command: 'powershell.exe', args: ['-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File', files.runnerPath] };
  }, timeout, business);
  if (!result.envelope) {
    if (result.error) throw new Error(getExecFailureMessage(result.error, result.error.stderr?.toString() ?? '', timeout, transport));
    throw new Error('JSX terminated without a verified result file.');
  }
  const value = result.envelope.payload as JsxResult;
  if (value.error) {
    const error = structuredResultError(value);
    if (binding && result.envelope.type === 'preflight' && typeof value.code === 'string' && (value.code.startsWith('DPM_DOCUMENT_') || value.code.startsWith('DPM_OBJECT_REFERENCE_'))) {
      binding.rejected = error.message;
    }
    throw error;
  }
  if (binding && typeof value.__dpmDocumentStageToken === 'string') {
    binding.stageToken = value.__dpmDocumentStageToken;
    delete value.__dpmDocumentStageToken;
  }
  return result.beforeExit && !Array.isArray(value) ? { ...value, transport_result_file_completion: true } : value;
}

/**
 * JSX を実行する（排他制御付き — 公開 API）
 * pendingCount は jsxLimit の外側で管理し、キュー待ちのタスクも追跡する
 */
export async function executeJsx(
  jsxCode: string,
  params?: unknown,
  options?: { timeout?: number; activate?: boolean; business?: boolean },
): Promise<JsxResult> {
  pendingCount++;
  try {
    return await jsxLimit(() => executeJsxRaw(
      jsxCode,
      params,
      options?.timeout ?? TIMEOUT_NORMAL,
      options?.activate ?? false,
      options?.business ?? false,
    ));
  } finally {
    pendingCount--;
    if (pendingCount === 0 && pendingResolvers.length > 0) {
      pendingResolvers.splice(0).forEach((r) => r());
    }
  }
}

/**
 * 重い処理用の JSX 実行。heavy はタイムアウトだけを意味し、前面化はしない。
 */
export async function executeJsxHeavy(
  jsxCode: string,
  params?: unknown,
  options?: { activate?: boolean; business?: boolean },
): Promise<JsxResult> {
  return executeJsx(jsxCode, params, { timeout: TIMEOUT_HEAVY, ...options });
}

// ─── デバッグ用エクスポート ──────────────────────────────────────────────────
export { getTransport as TRANSPORT };
