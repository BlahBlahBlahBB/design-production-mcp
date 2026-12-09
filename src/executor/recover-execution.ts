import { execFileSync } from "node:child_process";
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { executionRoot, finishRecovery, isId, readPending } from "./execution-coordinator.js";

interface ProcessEntry { pid: number; executable: string; command: string }
function inspectProcesses(): ProcessEntry[] {
  const options = { encoding: "utf8" as const, maxBuffer: 8 * 1024 * 1024, timeout: 3000 };
  if (process.platform === "win32") {
    const command = "Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress";
    const rows = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], options));
    return (Array.isArray(rows) ? rows : [rows]).map(row => ({
      pid: row.ProcessId, executable: row.Name, command: row.CommandLine ?? "",
    }));
  }
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("No process-identity verifier is available for this platform.");
  const commands = new Map<string, string>();
  for (const line of execFileSync("/bin/ps", ["-axww", "-o", "pid=", "-o", "args="], options).split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match) commands.set(match[1], match[2]);
  }
  return execFileSync("/bin/ps", ["-axww", "-o", "pid=", "-o", "comm="], options).split("\n").flatMap(line => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), executable: match[2], command: commands.get(match[1]) ?? "" }] : [];
  });
}

function runtimeIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

export function recoverExecution(
  id: string, documentReviewed: boolean, processes = inspectProcesses, ownerAlive = runtimeIsAlive,
) {
  if (!isId(id) || !documentReviewed) throw new Error("An execution ID and explicit target document/output review are required.");
  const pending = readPending();
  if (!pending || pending.callId !== id) throw new Error("Execution ID does not match the pending record.");
  if (ownerAlive(pending.ownerPid)) throw new Error("Stop the original DPM Runtime after reviewing the target.");
  const root = executionRoot();
  const lock = join(root, `recover-${id}`);
  const fd = openSync(lock, "wx", 0o600);
  try {
    writeFileSync(fd, String(process.pid));
    const entries = processes();
    if (!entries.some(row => row.pid === process.pid) || entries.some(row => typeof row.executable !== "string")) {
      throw new Error("The process snapshot could not be verified.");
    }
    const runner = pending.dispatchId && join(root, pending.dispatchId).replaceAll("\\", "/").toLowerCase();
    for (const entry of entries) {
      if (entry.pid === process.pid) continue;
      const illustrator = /(?:^|[\\/])(?:Adobe )?Illustrator(?: \(Beta\))?(?:\.exe)?$/i.test(entry.executable);
      const nativeRunner = runner && entry.command.replaceAll("\\", "/").toLowerCase().includes(runner + "/run.");
      if (illustrator || nativeRunner) throw new Error("Quit Illustrator and confirm that the original native runner has stopped.");
    }
    finishRecovery(pending);
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [flag, executionId, reviewed, ...extra] = process.argv.slice(2);
    if (flag !== "--execution-id" || reviewed !== "--document-reviewed" || extra.length) {
      throw new Error("Usage: node dist/src/executor/recover-execution.js --execution-id <id> --document-reviewed");
    }
    recoverExecution(executionId, true);
    process.stdout.write("DPM_RECOVERY_COMPLETE: Write protection released. Start a fresh request only after reviewing prior changes.\n");
  } catch (error) {
    process.stderr.write(`DPM_RECOVERY_REFUSED: ${error instanceof Error ? error.message : "Verification failed."}\n`);
    process.exitCode = 1;
  }
}
