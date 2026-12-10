import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const excludedDirectories = new Set(['.git', 'node_modules', '.build', '.build-cache', 'dist', 'output', 'artifacts', 'archives', 'evidence', '.codex-validation']);

function shouldExclude(path) {
  return path.split('/').some(component => excludedDirectories.has(component)) || path.endsWith('/.DS_Store');
}

export async function snapshotTree(root) {
  const base = root;
  const files = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = relative(base, absolute).split(sep).join('/');
      const status = await lstat(absolute);
      if (status.isDirectory()) {
        files.push({ path, type: 'directory', mode: status.mode & 0o777 });
        await walk(absolute);
      } else if (status.isSymbolicLink()) {
        const { readlink } = await import('node:fs/promises');
        files.push({ path, type: 'symlink', target: await readlink(absolute) });
      } else if (status.isFile()) {
        files.push({ path, type: 'file', mode: status.mode & 0o777, size: status.size,
          sha256: sha256(await readFile(absolute)) });
      } else {
        throw new Error(`IDENTITY_UNSUPPORTED_FILE_TYPE:${path}`);
      }
    }
  }
  await walk(root);
  const canonical = files.map(item => item.type === 'file'
    ? `F\t${item.path}\t${item.mode.toString(8)}\t${item.size}\t${item.sha256}\n`
    : item.type === 'symlink' ? `L\t${item.path}\t${item.target}\n`
      : `D\t${item.path}\t${item.mode.toString(8)}\n`).join('');
  return { files, sha256: sha256(Buffer.from(canonical, 'utf8')) };
}

export async function captureSourceIdentity(sourceRoot, {
  buildId = randomUUID(), buildConfiguration = 'unspecified', buildStartedAt = new Date().toISOString(), runtimeDomain = 'production',
} = {}) {
  const trackedPaths = new Set((await execFileAsync('git', ['ls-files', '--cached', '-z'], { cwd: sourceRoot })).stdout.split('\0').filter(Boolean));
  const untrackedPaths = new Set((await execFileAsync('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: sourceRoot })).stdout.split('\0').filter(Boolean));
  const paths = [...new Set([...trackedPaths, ...untrackedPaths])]
    .filter(path => !shouldExclude(path)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const entries = [];
  for (const path of paths) {
    try {
      const status = await lstat(join(sourceRoot, path));
      if (status.isDirectory()) continue;
      if (status.isSymbolicLink()) {
        const { readlink } = await import('node:fs/promises');
        entries.push({ path, origin: trackedPaths.has(path) ? 'tracked' : 'untracked', type: 'symlink', target: await readlink(join(sourceRoot, path)) });
      } else if (status.isFile()) {
        entries.push({ path, origin: trackedPaths.has(path) ? 'tracked' : 'untracked', type: 'file', mode: status.mode & 0o777, size: status.size,
          sha256: sha256(await readFile(join(sourceRoot, path))) });
      } else entries.push({ path, origin: trackedPaths.has(path) ? 'tracked' : 'untracked', type: 'unsupported' });
    } catch (error) {
      if (error?.code === 'ENOENT') entries.push({ path, origin: trackedPaths.has(path) ? 'tracked' : 'untracked', type: 'missing' });
      else throw error;
    }
  }
  const canonical = entries.map(item => item.type === 'file'
    ? `F\t${item.origin}\t${item.path}\t${item.mode.toString(8)}\t${item.size}\t${item.sha256}\n`
    : item.type === 'symlink' ? `L\t${item.origin}\t${item.path}\t${item.target}\n`
      : `${item.type.toUpperCase()}\t${item.origin}\t${item.path}\n`).join('');
  const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot })).stdout.trim();
  const branch = (await execFileAsync('git', ['branch', '--show-current'], { cwd: sourceRoot })).stdout.trim();
  const status = (await execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: sourceRoot })).stdout;
  const lockPaths = [
    'runtime/package.json', 'runtime/package-lock.json',
    'desktop-product/desktop/runtime-host/Package.swift', 'desktop-product/desktop/runtime-host/Package.resolved',
    'desktop-product/desktop/app-shell/Package.swift', 'desktop-product/desktop/app-shell/Package.resolved',
    'desktop-product/desktop/runtime-bundle/node-runtime.json',
  ];
  const dependencies = [];
  for (const path of lockPaths) {
    try { dependencies.push({ path, sha256: sha256(await readFile(join(sourceRoot, path))) }); }
    catch (error) { if (error?.code === 'ENOENT') dependencies.push({ path, status: 'missing' }); else throw error; }
  }
  const sourceFingerprint = sha256(Buffer.from(canonical, 'utf8'));
  return {
    schemaVersion: 1,
    buildId,
    buildConfiguration,
    runtimeDomain,
    buildStartedAt,
    sourceRevision: revision,
    sourceBranch: branch,
    sourceDirty: status.length > 0,
    sourceFingerprint,
    sourceFiles: entries,
    dependencies,
    toolchain: {
      node: process.version,
      nodeInputSHA256: sha256(await readFile(process.execPath)),
      swift: (await execFileAsync('swift', ['--version'], { cwd: sourceRoot })).stdout.trim().split('\n')[0],
    },
    buildFinishedAt: null,
    buildProducts: null,
    signature: null,
  };
}

export function canonicalManifestBytes(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// Match the launch verifier's Runtime tree format. The manifest is sealed
// separately and excluded from its own content digest.
async function runtimeContentDigest(root) {
  const digest = createHash('sha256');
  async function visit(directory) {
    const entries = await readdir(directory);
    entries.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    for (const name of entries) {
      const file = join(directory, name);
      const path = relative(root, file);
      if (path === 'runtime-manifest.json') continue;
      const status = await lstat(file);
      if (status.isSymbolicLink()) {
        const { readlink } = await import('node:fs/promises');
        digest.update(`L ${path}\n${await readlink(file)}\n`);
      } else if (status.isDirectory()) {
        digest.update(`D ${path}\n`);
        await visit(file);
      } else if (status.isFile()) {
        digest.update(`F ${path} ${status.mode & 0o7777}\n`);
        digest.update(await readFile(file));
      } else {
        throw new Error('APP_RUNTIME_FILE_TYPE_INVALID');
      }
    }
  }
  await visit(root);
  return digest.digest('hex');
}

export async function captureSignedAppIdentity(appPath) {
  const app = appPath;
  const tree = await snapshotTree(app);
  const plistPath = join(app, 'Contents', 'Info.plist');
  const plistJSON = await execFileAsync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath]);
  const info = JSON.parse(plistJSON.stdout);
  const embeddedPath = join(app, 'Contents', 'Resources', 'BuildIdentity.json');
  const embedded = JSON.parse(await readFile(embeddedPath, 'utf8'));
  const runtimeRoot = join(app, 'Contents', 'Resources', 'DPMRuntime');
  const runtimeManifest = JSON.parse(await readFile(join(runtimeRoot, 'runtime-manifest.json'), 'utf8'));
  const desktopPath = join(app, 'Contents', 'MacOS', info.CFBundleExecutable);
  const nodePath = join(runtimeRoot, 'node', 'bin', 'node');
  const code = await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { maxBuffer: 4 * 1024 * 1024 });
  const sparkleBinary = join(app, 'Contents', 'Frameworks', 'Sparkle.framework', 'Versions', 'B', 'Sparkle');
  const [loadResult, commandsResult, appArchResult, sparkleArchResult] = await Promise.all([
    execFileAsync('/usr/bin/otool', ['-L', desktopPath]),
    execFileAsync('/usr/bin/otool', ['-l', desktopPath]),
    execFileAsync('/usr/bin/lipo', ['-archs', desktopPath]),
    execFileAsync('/usr/bin/lipo', ['-archs', sparkleBinary]),
  ]);
  if (!loadResult.stdout.split('\n').some(line => line.trim().startsWith('@rpath/Sparkle.framework/Versions/B/Sparkle ')))
    throw new Error('APP_SPARKLE_LOAD_COMMAND_MISSING');
  const rpaths = [];
  let readingRPath = false;
  for (const line of commandsResult.stdout.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === 'cmd') readingRPath = fields[1] === 'LC_RPATH';
    else if (readingRPath && fields[0] === 'path') { rpaths.push(fields[1]); readingRPath = false; }
  }
  if (!rpaths.includes('@executable_path/../Frameworks')) throw new Error('APP_SPARKLE_FRAMEWORK_RPATH_MISSING');
  const appArchitectures = appArchResult.stdout.trim().split(/\s+/);
  const sparkleArchitectures = new Set(sparkleArchResult.stdout.trim().split(/\s+/));
  if (!appArchitectures.length || appArchitectures.some(arch => !sparkleArchitectures.has(arch)))
    throw new Error('APP_SPARKLE_ARCHITECTURE_MISMATCH');
  let details = '';
  try {
    const result = await execFileAsync('/usr/bin/codesign', ['-dv', '--verbose=4', app], { maxBuffer: 4 * 1024 * 1024 });
    details = `${result.stdout}\n${result.stderr}`;
  } catch (error) { details = `${error.stdout ?? ''}\n${error.stderr ?? ''}`; }
  const signature = {};
  for (const key of ['Identifier', 'TeamIdentifier', 'CDHash', 'Signature']) {
    const value = new RegExp(`^${key}=([^\\r\\n]+)`, 'm').exec(details)?.[1];
    if (value) signature[key.toLowerCase()] = value;
  }
  if (info.DPMBuildID !== embedded.buildId || info.DPMSourceIdentitySHA256 !== embedded.sourceFingerprint ||
      info.DPMRuntimeDomain !== embedded.runtimeDomain || runtimeManifest.buildId !== embedded.buildId ||
      runtimeManifest.sourceIdentitySHA256 !== embedded.sourceFingerprint || runtimeManifest.runtimeDomain !== embedded.runtimeDomain) {
    throw new Error('APP_BUILD_IDENTITY_MISMATCH');
  }
  const nodeHash = sha256(await readFile(nodePath));
  if (nodeHash !== runtimeManifest.nodeBinarySHA256 || nodeHash !== embedded.buildProducts?.nodeExecutableSHA256)
    throw new Error('APP_NODE_IDENTITY_MISMATCH');
  if (runtimeManifest.runtimeContentSHA256 !== embedded.buildProducts?.runtimeContentSHA256 ||
      runtimeManifest.runtimeContentSHA256 !== await runtimeContentDigest(runtimeRoot))
    throw new Error('APP_RUNTIME_IDENTITY_MISMATCH');
  const runtimeTree = await snapshotTree(runtimeRoot);
  const productStdio = join(runtimeRoot, 'app', 'dist', 'src', 'mcp', 'stdio.js');
  const productMcp = runtimeManifest.runtimeMode === 'original-mcp' &&
    ['plan-b-qa', 'r7a-p0-01-candidate'].includes(embedded.runtimeDomain);
  if (productMcp) {
    const stdio = await lstat(productStdio);
    if (!stdio.isFile() || runtimeManifest.originalSourceCommit !== embedded.buildProducts?.originalSourceCommit ||
        runtimeManifest.originalSourceTree !== embedded.buildProducts?.originalSourceTree) {
      throw new Error('ORIGINAL_RUNTIME_IDENTITY_MISMATCH');
    }
  } else {
    try { await lstat(productStdio); throw new Error('PRODUCT_STDIO_PRESENT'); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    finalSignedArtifact: true,
    appPath: app,
    bundleIdentifier: info.CFBundleIdentifier,
    buildId: embedded.buildId,
    runtimeDomain: embedded.runtimeDomain,
    sourceFingerprint: embedded.sourceFingerprint,
    infoPlistSHA256: await sha256(await readFile(plistPath)),
    desktopExecutable: { path: `Contents/MacOS/${info.CFBundleExecutable}`, sha256: await sha256(await readFile(desktopPath)) },
    nodeExecutable: { path: 'Contents/Resources/DPMRuntime/node/bin/node', sha256: nodeHash },
    runtime: { fileManifest: runtimeTree.files, deterministicTreeSHA256: runtimeTree.sha256,
      runtimeContentSHA256: runtimeManifest.runtimeContentSHA256, productStdioExcluded: !productMcp,
      sparkleLoadCommand: '@rpath/Sparkle.framework/Versions/B/Sparkle', sparkleRPaths: rpaths,
      sparkleArchitectures: [...sparkleArchitectures].sort(),
      ...(productMcp ? { originalSourceCommit: runtimeManifest.originalSourceCommit,
        originalSourceTree: runtimeManifest.originalSourceTree, packageLockSHA256: runtimeManifest.packageLockSHA256,
        jsxSHA256: runtimeManifest.jsxSHA256 } : {}) },
    appBundle: { fileManifest: tree.files, deterministicTreeSHA256: tree.sha256 },
    signature: { verified: code.stderr === '' || code.code === undefined, result: 'codesign --verify --deep --strict succeeded', details: signature },
  };
}

export { sha256 };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'source') {
    const [sourceRoot, destination, buildId, buildConfiguration, runtimeDomain] = args;
    if (!sourceRoot || !destination || !buildId || !buildConfiguration || !runtimeDomain) {
      console.error('Usage: artifact-identity.mjs source SOURCE_ROOT OUTPUT_JSON BUILD_ID CONFIGURATION RUNTIME_DOMAIN');
      process.exit(64);
    }
    const manifest = await captureSourceIdentity(sourceRoot, { buildId, buildConfiguration, runtimeDomain });
    await writeFile(destination, canonicalManifestBytes(manifest), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ buildId: manifest.buildId, sourceFingerprint: manifest.sourceFingerprint,
      sourceRevision: manifest.sourceRevision, sourceDirty: manifest.sourceDirty, inputFiles: manifest.sourceFiles.length }));
  } else if (command === 'app') {
    const [appPath, destination] = args;
    if (!appPath || !destination) {
      console.error('Usage: artifact-identity.mjs app APP_PATH OUTPUT_JSON');
      process.exit(64);
    }
    const manifest = await captureSignedAppIdentity(appPath);
    await writeFile(destination, canonicalManifestBytes(manifest), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ appPath, buildId: manifest.buildId, bundleIdentifier: manifest.bundleIdentifier,
      deterministicTreeSHA256: manifest.appBundle.deterministicTreeSHA256,
      signatureVerified: manifest.signature.verified }));
  } else {
    console.error('Usage: artifact-identity.mjs {source|app} ...');
    process.exit(64);
  }
}
