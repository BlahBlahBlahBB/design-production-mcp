import { open, mkdir } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export type QANativeStage =
  | 'HANDLER_ENTERED' | 'JSX_PREPARED' | 'NATIVE_SPAWN_REQUESTED'
  | 'NATIVE_SPAWNED' | 'NATIVE_EXITED' | 'NATIVE_TIMEOUT'
  | 'RESULT_FILE_CHECKED' | 'RESULT_PARSED' | 'EXECUTION_FINISHED'
  | 'TEMP_FILES_RETAINED';

export interface QADiagnosticEvent {
  requestId: string;
  stage: QANativeStage;
  elapsedMs: number;
  executionStage?: string;
  classification?: string;
  nativePid?: number | null;
  exitCode?: number | null;
  signal?: string | null;
  nativeErrorNumber?: number | null;
  timeoutMs?: number;
  resultFilePath?: string;
  resultFilePresent?: boolean | null;
  resultParse?: 'success' | 'failure';
}

export function defaultQALogDirectory(): string {
  return process.env.DPM_EXECUTION_QA_LOG_DIR
    || path.join(os.homedir(), 'Library', 'Logs', 'DPM Desktop', 'ExecutionBridge');
}

/** Durable, content-free JSONL event writer. One fsync per stage, before temp cleanup. */
export async function appendQADiagnostic(
  event: QADiagnosticEvent,
  directory = defaultQALogDirectory(),
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const logPath = path.join(directory, `${event.requestId}.jsonl`);
  const file = await open(logPath, 'a', 0o600);
  try {
    await file.write(`${JSON.stringify(event)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  return logPath;
}
