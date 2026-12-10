import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendQADiagnostic, type QADiagnosticEvent } from '../src/illustrator/core/ie3jp/executor/qa-execution-log.js';

test('QA execution events persist six native terminal scenarios without request/content leakage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dpm-exec-diag-'));
  const scenarios = [
    { name: 'success', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_SPAWNED','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'success' },
    { name: 'spawn-failed', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'spawn_error' },
    { name: 'nonzero-exit', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_SPAWNED','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'native_error' },
    { name: 'timeout', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_SPAWNED','NATIVE_TIMEOUT','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'transport_timeout' },
    { name: 'missing-result', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_SPAWNED','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'result_missing' },
    { name: 'unknown', stages: ['HANDLER_ENTERED','JSX_PREPARED','NATIVE_SPAWN_REQUESTED','NATIVE_SPAWNED','NATIVE_TIMEOUT','NATIVE_EXITED','RESULT_FILE_CHECKED','RESULT_PARSED','EXECUTION_FINISHED'], final: 'unknown_execution_result' },
  ] as const;
  try {
    for (const [index, scenario] of scenarios.entries()) {
      const requestId = `qa-request-${index}`;
      for (const stage of scenario.stages) {
        const event: QADiagnosticEvent = {
          requestId, stage, elapsedMs: index + 1,
          ...(stage === 'NATIVE_SPAWNED' ? { nativePid: 4000 + index } : {}),
          ...(stage === 'NATIVE_EXITED' ? { exitCode: scenario.final === 'success' ? 0 : 1, signal: null } : {}),
          ...(stage === 'NATIVE_TIMEOUT' ? { timeoutMs: 30_000 } : {}),
          ...(stage === 'RESULT_FILE_CHECKED' ? { resultFilePath: `/tmp/${requestId}/result.json`, resultFilePresent: scenario.final === 'success' } : {}),
          ...(stage === 'RESULT_PARSED' ? { resultParse: scenario.final === 'success' ? 'success' : 'failure', classification: scenario.final } : {}),
          ...(stage === 'EXECUTION_FINISHED' ? { classification: scenario.final } : {}),
        };
        await appendQADiagnostic(event, root);
      }
      const lines = (await readFile(path.join(root, `${requestId}.jsonl`), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(lines.map((line: QADiagnosticEvent) => line.stage), scenario.stages);
      assert.ok(lines.every((line: QADiagnosticEvent) => line.requestId === requestId));
      assert.equal(lines.at(-1).classification, scenario.final);
      assert.ok(!JSON.stringify(lines).includes('Bearer'));
      assert.ok(!JSON.stringify(lines).includes('DPM_TEST'));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
