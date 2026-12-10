#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { captureSignedAppIdentity } from './artifact-identity.mjs';

const [appPath, sourceRoot, outputPath] = process.argv.slice(2);
if (!appPath || !sourceRoot || !outputPath) throw new Error('USAGE: verify-reusable-shell APP SOURCE_ROOT OUTPUT_JSON');
const verified = await captureSignedAppIdentity(appPath);
const appIdentity = JSON.parse(await readFile(join(appPath, 'Contents/Resources/BuildIdentity.json'), 'utf8'));
if (verified.bundleIdentifier !== 'com.dpm.desktop.plan-b-qa' || verified.runtimeDomain !== 'plan-b-qa') {
  throw new Error('REUSED_SHELL_PRODUCT_DOMAIN_MISMATCH');
}

const roots = ['desktop/app-shell', 'desktop/runtime-host'];
const baseline = new Map(appIdentity.sourceFiles
  .filter(item => item.type === 'file' && roots.some(root => item.path.startsWith(`${root}/`)))
  .map(item => [item.path, item]));
const current = new Map();
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.build' || entry.name === '.DS_Store') continue;
    const path = join(directory, entry.name);
    const rel = relative(sourceRoot, path).split(sep).join('/');
    const info = await lstat(path);
    if (info.isDirectory()) await walk(path);
    else if (info.isFile()) current.set(rel, {
      sha256: createHash('sha256').update(await readFile(path)).digest('hex'),
      mode: info.mode & 0o777,
    });
    else throw new Error(`REUSED_SHELL_SOURCE_ENTRY_UNSUPPORTED:${rel}`);
  }
}
for (const root of roots) await walk(join(sourceRoot, root));
const mismatches = [];
for (const [path, item] of current) {
  const previous = baseline.get(path);
  if (!previous || previous.sha256 !== item.sha256 || previous.mode !== item.mode) mismatches.push(path);
}
for (const path of baseline.keys()) if (!current.has(path)) mismatches.push(path);
if (mismatches.length) throw new Error(`REUSED_SHELL_SOURCE_MISMATCH:${mismatches.join(',')}`);

const executablePath = join(appPath, 'Contents/MacOS/DPMDesktop');
const executableSHA256 = createHash('sha256').update(await readFile(executablePath)).digest('hex');
const result = {
  schemaVersion: 1,
  reusedFromBuildId: appIdentity.buildId,
  reusedFromSourceFingerprint: appIdentity.sourceFingerprint,
  checkedSourceFiles: current.size,
  sourceMismatches: 0,
  executableSHA256,
  runtimeContentSHA256: verified.runtime.runtimeContentSHA256,
  priorAppSignatureVerified: verified.signature.verified,
  reusedBinaryScope: 'unchanged Desktop shell and Runtime Host sources; candidate Runtime is rebuilt separately',
};
await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
