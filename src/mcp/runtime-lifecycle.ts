import { cleanupTmpDirSync, ensureTmpDir } from "../illustrator/core/ie3jp/executor/file-transport.js";
import { waitForPendingExecutions } from "../illustrator/core/ie3jp/executor/jsx-runner.js";

let initialization: Promise<void> | undefined;
/** Process-wide initialization shared by stdio and Desktop HTTP entrypoints. */
export function initializeRuntime(): Promise<void> {
  if (!initialization) {
    initialization = ensureTmpDir().then(() => { process.once("exit", cleanupTmpDirSync); });
  }
  return initialization;
}
export async function drainRuntime(): Promise<void> { await waitForPendingExecutions(); }
