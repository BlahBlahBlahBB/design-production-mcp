#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const [sourceRoot, previousApp, sparkleXCFramework, outputRoot] = process.argv.slice(2);
if (![sourceRoot, previousApp, sparkleXCFramework, outputRoot].every(value => value?.startsWith('/')))
  throw new Error('USAGE: prepare-r7a-swift-package.mjs SOURCE_ROOT R6D_APP SPARKLE_XCFRAMEWORK OUTPUT_ROOT');

await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(previousApp, 'Contents/Frameworks/Sparkle.framework')]);
const xcfInfo = JSON.parse((await execFileAsync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(sparkleXCFramework, 'Info.plist')])).stdout);
const slice = xcfInfo.AvailableLibraries?.find(item => item.SupportedPlatform === 'macos' &&
  !item.SupportedPlatformVariant && item.SupportedArchitectures?.includes('arm64'));
if (!slice) throw new Error('SPARKLE_ARM64_MACOS_SLICE_MISSING');
const xcfFramework = join(sparkleXCFramework, slice.LibraryIdentifier, slice.LibraryPath);
const appFramework = join(previousApp, 'Contents/Frameworks/Sparkle.framework');
const appBinary = join(appFramework, 'Versions/B/Sparkle');
const xcfBinary = join(xcfFramework, 'Versions/B/Sparkle');
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
if (await hash(appBinary) !== await hash(xcfBinary)) throw new Error('SPARKLE_BINARY_DIFFERS_FROM_SIGNED_R6D_APP');
const arch = (await execFileAsync('/usr/bin/lipo', ['-archs', xcfBinary])).stdout.trim().split(/\s+/);
if (!arch.includes('arm64')) throw new Error('SPARKLE_ARM64_ARCH_MISSING');

await mkdir(outputRoot, { recursive: false });
const swiftRoot = join(outputRoot, 'swift-source');
const desktop = join(swiftRoot, 'desktop');
await mkdir(desktop, { recursive: true });
await cp(join(sourceRoot, 'desktop/app-shell'), join(desktop, 'app-shell'), { recursive: true, filter: path => !path.includes('/.build') });
await cp(join(sourceRoot, 'desktop/runtime-host'), join(desktop, 'runtime-host'), { recursive: true, filter: path => !path.includes('/.build') });
const sparklePackage = join(desktop, 'SparkleLocal');
await mkdir(sparklePackage, { recursive: true });
await cp(sparkleXCFramework, join(sparklePackage, 'Sparkle.xcframework'), { recursive: true });
await writeFile(join(sparklePackage, 'Package.swift'), `// swift-tools-version: 6.0\nimport PackageDescription\nlet package = Package(name: "SparkleLocal", products: [.library(name: "Sparkle", targets: ["Sparkle"])], targets: [.binaryTarget(name: "Sparkle", path: "Sparkle.xcframework")])\n`);

const packagePath = join(desktop, 'app-shell/Package.swift');
let manifest = await readFile(packagePath, 'utf8');
const remote = '.package(url: "https://github.com/sparkle-project/Sparkle.git", exact: "2.10.1")';
if (!manifest.includes(remote) || manifest.split(remote).length !== 2) throw new Error('UNEXPECTED_SPARKLE_PACKAGE_DECLARATION');
manifest = manifest.replace(remote, '.package(path: "../SparkleLocal")')
  .replace('.product(name: "Sparkle", package: "Sparkle")', '.product(name: "Sparkle", package: "SparkleLocal")');
await writeFile(packagePath, manifest);
await rm(join(desktop, 'app-shell/Package.resolved'), { force: true });

const result = {
  schemaVersion: 1,
  sourceRootIsCopiedR6DTree: true,
  swiftPackageOverlay: 'source-identical app-shell/runtime-host; only SwiftPM Sparkle URL replaced by local binary package',
  sparkleSHA256: await hash(xcfBinary),
  sparkleArchitectures: arch,
  previousSignedAppFrameworkVerified: true,
  previousAppSparkleBinaryMatched: true,
  overlayPackagePath: join(desktop, 'app-shell'),
};
await writeFile(join(outputRoot, 'input-manifest.json'), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify(result));
