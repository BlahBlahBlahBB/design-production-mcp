import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

/** One-shot QA admission. A durable marker conservatively remains UNKNOWN even
 * after a response, because handler settlement is not a native terminal receipt. */
export class QaReadAdmission {
  private busy = false;
  constructor(private readonly marker: string) {}
  async run<T>(invoke: () => Promise<T>): Promise<{ code: 'MCP_BUSY' | 'UNKNOWN_EXECUTION_BLOCKED' } | { code: 'DISPATCHED'; value: T }> {
    if (this.busy) return { code: 'MCP_BUSY' };
    this.busy = true;
    try {
      const directory = dirname(this.marker);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      let file;
      try { file = await open(this.marker, 'wx', 0o600); }
      catch { return { code: 'UNKNOWN_EXECUTION_BLOCKED' }; }
      try { await file.writeFile('UNKNOWN: QA read dispatch may have occurred\n'); await file.sync(); }
      finally { await file.close(); }
      const dir = await open(directory, 'r');
      try { await dir.sync(); } finally { await dir.close(); }
      const value = await invoke();
      return { code: 'DISPATCHED', value };
    } finally { this.busy = false; }
  }
}
