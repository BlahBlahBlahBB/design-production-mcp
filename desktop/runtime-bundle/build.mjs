#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const builderDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(builderDirectory, '..', '..');
const outputRoot = join(builderDirectory, 'output');
const finalRuntimeDirectory = join(outputRoot, 'DPMRuntime');
const configPath = process.env.DPM_RUNTIME_NODE_CONFIG
  ? resolve(process.env.DPM_RUNTIME_NODE_CONFIG)
  : join(builderDirectory, 'node-runtime.json');
const config = JSON.parse(await readFile(configPath, 'utf8'));

function fail(message) {
  throw new Error(`Runtime bundle invariant failed: ${message}`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function sha256File(path) {
  return sha256(await readFile(path));
}

async function run(command, args, cwd) {
  await execFileAsync(command, args, { cwd, maxBuffer: 16 * 1024 * 1024 });
}

async function requireCleanGitWorktree() {
  const { stdout } = await execFileAsync(
    'git',
    ['status', '--porcelain=v1', '--untracked-files=all'],
    { cwd: repositoryRoot },
  );
  if (stdout.trim()) fail('a clean Git worktree is required for runtime bundle assembly');
  return (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot })).stdout.trim();
}

async function downloadPinnedArtifact(destination) {
  const response = await fetch(config.sourceURL);
  if (!response.ok) fail(`Node artifact download returned HTTP ${response.status}`);
  const artifact = Buffer.from(await response.arrayBuffer());
  const actualSHA256 = sha256(artifact);
  if (actualSHA256 !== config.expectedSHA256) {
    fail(`Node artifact SHA-256 mismatch (expected ${config.expectedSHA256}, got ${actualSHA256})`);
  }
  await writeFile(destination, artifact, { mode: 0o600 });
  return actualSHA256;
}

async function hashTree(root, { exclude = new Set() } = {}) {
  const hasher = createHash('sha256');
  async function visit(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = join(current, entry.name);
      const relativePath = relative(root, absolute).split(sep).join('/');
      if (exclude.has(relativePath)) continue;
      const info = await lstat(absolute);
      if (info.isDirectory()) {
        hasher.update(`D ${relativePath}\n`);
        await visit(absolute);
      } else if (info.isSymbolicLink()) {
        const { readlink } = await import('node:fs/promises');
        hasher.update(`L ${relativePath}\n${await readlink(absolute)}\n`);
      } else if (info.isFile()) {
        hasher.update(`F ${relativePath} ${info.mode & 0o777}\n`);
        hasher.update(await readFile(absolute));
      } else {
        fail(`unsupported filesystem entry in runtime: ${relativePath}`);
      }
    }
  }
  await visit(root);
  return hasher.digest('hex');
}

async function countAndSize(root) {
  let files = 0;
  let bytes = 0;
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) {
        const info = await stat(absolute);
        files += 1;
        bytes += info.size;
      }
    }
  }
  await visit(root);
  return { files, bytes };
}

async function assertFile(path, description) {
  let info;
  try { info = await stat(path); } catch { fail(`missing ${description}: ${path}`); }
  if (!info.isFile()) fail(`${description} is not a file: ${path}`);
}

async function main() {
  const sourceRevision = await requireCleanGitWorktree();
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    fail(`builder supports only darwin-arm64, got ${process.platform}-${process.arch}`);
  }
  if (config.schemaVersion !== 1 || config.platform !== 'darwin' || config.architecture !== 'arm64') {
    fail('invalid pinned Node runtime configuration');
  }

  await run('npm', ['run', 'build'], repositoryRoot);
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  const stagingRoot = await mkdtemp(join(tmpdir(), 'dpm-runtime-bundle-'));
  const stagingRuntime = join(stagingRoot, 'DPMRuntime');
  const artifactPath = join(stagingRoot, config.artifactName);

  try {
    const verifiedNodeSHA256 = await downloadPinnedArtifact(artifactPath);
    await run('tar', ['-xzf', artifactPath, '-C', stagingRoot], stagingRoot);
    const extractedRoot = join(stagingRoot, config.artifactName.replace('.tar.gz', ''));
    const nodeSource = join(extractedRoot, 'bin', 'node');
    const nodeLicense = join(extractedRoot, 'LICENSE');
    await assertFile(nodeSource, 'official Node executable');
    await assertFile(nodeLicense, 'official Node license');

    const runtimeNode = join(stagingRuntime, 'node');
    const runtimeApp = join(stagingRuntime, 'app');
    await mkdir(join(runtimeNode, 'bin'), { recursive: true });
    await mkdir(runtimeApp, { recursive: true });
    await cp(nodeSource, join(runtimeNode, 'bin', 'node'), { preserveTimestamps: false });
    await cp(nodeLicense, join(runtimeNode, 'LICENSE'), { preserveTimestamps: false });

    await cp(join(repositoryRoot, 'package.json'), join(runtimeApp, 'package.json'));
    await cp(join(repositoryRoot, 'package-lock.json'), join(runtimeApp, 'package-lock.json'));
    await run('npm', ['ci', '--omit=dev', '--ignore-scripts'], runtimeApp);
    await cp(join(repositoryRoot, 'dist'), join(runtimeApp, 'dist'), { recursive: true, preserveTimestamps: false });

    const entrypoint = join(runtimeApp, 'dist', 'src', 'mcp', 'http.js');
    const jsxHelper = join(runtimeApp, 'dist', 'src', 'illustrator', 'core', 'ie3jp', 'jsx', 'helpers', 'common.jsx');
    await assertFile(entrypoint, 'HTTP MCP entrypoint');
    await assertFile(jsxHelper, 'Illustrator JSX helper');
    const nodeVersion = (await execFileAsync(join(runtimeNode, 'bin', 'node'), ['--version'])).stdout.trim();
    if (nodeVersion !== config.nodeVersion) fail(`bundled Node reports ${nodeVersion}, expected ${config.nodeVersion}`);

    const packageLockSHA256 = await sha256File(join(runtimeApp, 'package-lock.json'));
    const distSHA256 = await hashTree(join(runtimeApp, 'dist'));
    const runtimeContentSHA256 = await hashTree(stagingRuntime);
    const productionDependencies = await countAndSize(join(runtimeApp, 'node_modules'));
    const manifest = {
      schemaVersion: 1,
      runtimeIdentifier: 'dpm-runtime',
      dpmPackageVersion: JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8')).version,
      sourceRevision,
      sourceDirty: false,
      nodeVersion: config.nodeVersion,
      nodePlatform: config.platform,
      nodeArchitecture: config.architecture,
      nodeArtifactName: config.artifactName,
      nodeSourceURL: config.sourceURL,
      pinnedNodeSHA256: config.expectedSHA256,
      verifiedNodeSHA256,
      packageLockSHA256,
      distSHA256,
      runtimeContentSHA256,
      runtimeEntrypoint: 'app/dist/src/mcp/http.js',
      requiredJsxHelper: 'app/dist/src/illustrator/core/ie3jp/jsx/helpers/common.jsx',
      productionDependencyFiles: productionDependencies.files,
      productionDependencyBytes: productionDependencies.bytes,
    };
    await writeFile(join(stagingRuntime, 'runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await assertFile(join(stagingRuntime, manifest.runtimeEntrypoint), 'manifest runtime entrypoint');
    await assertFile(join(stagingRuntime, manifest.requiredJsxHelper), 'manifest JSX helper');
    if (await hashTree(stagingRuntime, { exclude: new Set(['runtime-manifest.json']) }) !== runtimeContentSHA256) {
      fail('runtime content fingerprint changed during manifest generation');
    }

    await rename(stagingRuntime, finalRuntimeDirectory);
    console.log(JSON.stringify({ output: finalRuntimeDirectory, ...manifest }, null, 2));
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
