import type { Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { executionRoot } from '../../../../../executor/execution-coordinator.js';

const ttlMs = 10 * 60_000;
const maxRetained = 8;
const captureDir = /^capture-[A-Za-z0-9]{6}$/;

function isPrivate(info: Stats) {
  return info.isDirectory() && (!process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0));
}

async function ensurePrivate(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!isPrivate(await lstat(path))) throw new Error('PREVIEW_DIRECTORY_UNAVAILABLE');
  return realpath(path);
}

export async function allocatePreviewDirectory(): Promise<string> {
  const root = await ensurePrivate(executionRoot());
  const previews = await ensurePrivate(join(root, 'previews-v1'));
  let retained = 0;
  for (const entry of await readdir(previews, { withFileTypes: true })) {
    if (!captureDir.test(entry.name) || !entry.isDirectory()) continue;
    const directory = join(previews, entry.name);
    const info = await lstat(directory).catch(() => undefined);
    if (!info || !isPrivate(info)) continue;
    if (Date.now() - info.mtimeMs > ttlMs) {
      await rm(directory, { recursive: true, force: true });
    } else retained++;
  }
  // The existing execution coordinator serializes requests across this state root.
  if (retained >= maxRetained) throw new Error('PREVIEW_DIRECTORY_QUOTA');
  return mkdtemp(join(previews, 'capture-'));
}
