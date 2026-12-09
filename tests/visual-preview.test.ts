import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PNG } from 'pngjs';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';
import { capturePreviewJsx, capturePreviewSchema } from '../src/illustrator/core/ie3jp/tools/read/capture-preview.js';
import { allocatePreviewDirectory } from '../src/illustrator/core/ie3jp/tools/read/preview-files.js';
import { readPreviewPng } from '../src/illustrator/core/ie3jp/tools/read/preview-png.js';

const legacy = '12345678-1234-1234-1234-123456789abc';
const common = readFileSync(new URL('../src/illustrator/core/ie3jp/jsx/helpers/common.jsx', import.meta.url), 'utf8');

const dom = String.raw`
var CoordinateSystem={DOCUMENTCOORDINATESYSTEM:1,ARTBOARDCOORDINATESYSTEM:2};
var DocumentColorSpace={RGB:1,CMYK:2};
var writes=0, nativeCalls=[];
function guard(o,name,value) {
  Object.defineProperty(o,name,{get:function(){return value;},set:function(){writes++;throw Error("document mutation");}});
}
function item(uuid,note,bounds) {
  var p={visibleBounds:bounds};
  guard(p,"uuid",uuid);
  guard(p,"note",note);
  guard(p,"selected",false);
  guard(p,"hidden",false);
  guard(p,"locked",false);
  guard(p,"opacity",100);
  return p;
}
var a=item("target","old-note",[20,140,140,55]);
var b=item(undefined,"12345678-1234-1234-1234-123456789abc",[80,115,172,60]);
var zero=item("zero","",[100,10,100,10]);
var boards=[{artboardRect:[0,160,240,0]},{artboardRect:[300,190,460,70]},{artboardRect:[540,410,5340,290]}];
boards.getActiveArtboardIndex=function(){return 0;};
boards.setActiveArtboardIndex=function(){writes++;throw Error("artboard switch");};
var doc={pageItems:[a,b,zero],artboards:boards,documentColorSpace:1,
  getPageItemFromUuid:function(id){return id==="target"?a:id==="zero"?zero:null;},
  imageCapture:function(file,clip,options){
    nativeCalls.push({clip:clip,ppi:options.resolution,transparent:options.transparency});
    file.exists=true;
    if (typeof savePng === "function") savePng(file.path,clip,options);
  },
  save:function(){writes++;throw Error("document save");}
};
guard(doc,"selection",[a,b]);
var app={version:"30.8.1",coordinateSystem:1,documents:[doc]};
guard(app,"activeDocument",doc);
function ImageCaptureOptions(){}
`;

function simulate(overrides: object) {
  const input = JSON.stringify({
    mode: 'artboard', _previewPath: '/scratch/preview.png', max_dimension: 240,
    max_pixels: 1_048_576, transparency: true, ...overrides,
  });
  const fixture = `var PARAMS_PATH='params', RESULT_PATH='result', captured;
  function File(path){this.path=path;this.exists=false;this.parent={exists:true};}
  function readParamsFile(){return JSON.parse(${JSON.stringify(input)});}
  function writeResultFile(path,result){captured=result;}`;
  return JSON.parse(runInNewContext(common + '\n' + dom + fixture + capturePreviewJsx +
    '\njsonStringify({captured:captured,nativeCalls:nativeCalls,writes:writes});', {}, { timeout: 1000 }));
}

test('preview crop uses native document bounds and relative artboard-web coordinates without activation', () => {
  const board = simulate({ mode: 'artboard', artboard_index: 1, coordinate_system: 'artboard-web' });
  assert.deepEqual(board.captured.clip_region, { x: 0, y: 0, width: 160, height: 120 });
  assert.deepEqual(board.nativeCalls[0].clip, [300, 190, 460, 70]);
  const region = simulate({
    mode: 'region', artboard_index: 1, coordinate_system: 'artboard-web',
    region: { x: 15, y: 25, width: 100, height: 55 },
  });
  const document = simulate({
    mode: 'region', coordinate_system: 'document', region: { x: 315, y: 165, width: 100, height: 55 },
  });
  assert.deepEqual(region.nativeCalls[0].clip, [315, 165, 415, 110]);
  assert.deepEqual(region.nativeCalls, document.nativeCalls);
  assert.equal(region.writes + document.writes + board.writes, 0);
});
test('object and selection preview form an honest visible-bounds crop without writing UUIDs', () => {
  const objects = simulate({ mode: 'objects', uuids: ['target', legacy, 'target'] });
  const selection = simulate({ mode: 'selection' });
  assert.deepEqual(objects.nativeCalls, selection.nativeCalls);
  assert.deepEqual(selection.nativeCalls[0].clip, [20, 140, 172, 55]);
  assert.equal(objects.captured.target_object_count, 2);
  assert.equal(objects.captured.object_isolation, false);
  assert.deepEqual(objects.captured.object_identities.map((o: { identity_status: string }) => o.identity_status), ['NATIVE', 'LEGACY']);
  assert.equal(objects.writes + selection.writes, 0);
});
test('rejects invalid and over-budget inputs before native rasterization and respects the renderer PPI floor', () => {
  for (const [inputs, code] of [
    [{ artboard_index: 3 }, 'PREVIEW_ARTBOARD_OUT_OF_RANGE'],
    [{ mode: 'objects', uuids: ['not-found'] }, 'IDENTITY_UNAVAILABLE_OR_NOT_FOUND'],
    [{ mode: 'objects', uuids: ['zero'] }, 'PREVIEW_OBJECT_BOUNDS_UNAVAILABLE'],
    [{ mode: 'region', region: { x: 0, y: 0, width: 9000, height: 100 } }, 'PREVIEW_NATIVE_PIXEL_LIMIT'],
    [{ mode: 'region', region: { x: 0, y: 0, width: 0, height: 100 } }, 'PREVIEW_CLIP_INVALID'],
  ] as const) {
    const result = simulate(inputs);
    assert.equal(result.captured.code, code);
    assert.equal(result.nativeCalls.length, 0);
  }
  assert.equal(simulate({ artboard_index: 2 }).nativeCalls[0].ppi, 72);
  assert.equal(capturePreviewSchema.safeParse({ mode: 'artboard', output_path: '/existing/user.png' }).success, false);
  assert.equal(capturePreviewSchema.safeParse({ mode: 'artboard', max_dimension: 2049 }).success, false);
});

async function scratch(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dpm-preview-test-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

test('bounded PNG reduction preserves transparent edges and uses actual image dimensions', async t => {
  const root = await scratch(t);
  const path = join(root, 'test.png');
  const data = Buffer.alloc(120 * 30 * 4);
  for (let i = 0; i < 120 * 30; i++) {
    if (i % 2 === 0) {
      data[i * 4] = 240;
      data[i * 4 + 3] = 255;
    }
  }
  await writeFile(path, PNG.sync.write({ width: 120, height: 30, data }));
  const output = await readPreviewPng(path, 30, 150);
  assert.equal(output.nativeWidth, 120);
  assert.equal(output.nativeHeight, 30);
  assert.ok(output.width <= 30 && output.height * output.width <= 150);
  assert.ok(Math.abs(output.width / output.height - 4) < 0.5);
  assert.ok(output.downsampled);
  const decoded = PNG.sync.read(output.buffer);
  assert.equal(decoded.width, output.width);
  assert.equal(decoded.data[0], 240);
  assert.ok(decoded.data[3] > 0 && decoded.data[3] < 255);
});
test('no image is delivered from damaged, oversized or linked files', async t => {
  const root = await scratch(t);
  const path = join(root, 'bad.png');
  const png = PNG.sync.write({ width: 10, height: 10, data: Buffer.alloc(400) });
  await writeFile(path, png.subarray(0, -6));
  await assert.rejects(readPreviewPng(path, 64, 4096), /PREVIEW_PNG_INVALID/);
  png.writeUInt32BE(20_000, 16);
  await writeFile(path, png);
  await assert.rejects(readPreviewPng(path, 64, 4096), /PREVIEW_NATIVE_PIXEL_LIMIT/);
  await truncate(path, 16 * 1024 * 1024 + 1);
  await assert.rejects(readPreviewPng(path, 64, 4096), /PREVIEW_FILE_LIMIT/);
  await symlink(path, join(root, 'link.png'));
  await assert.rejects(readPreviewPng(join(root, 'link.png'), 64, 4096), /PREVIEW_FILE_INVALID/);
});

function setTestEnv(t: TestContext, next: Record<string, string>) {
  const old = Object.fromEntries(Object.keys(next).map(key => [key, process.env[key]]));
  Object.assign(process.env, next);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('private preview lease expires only managed directories and enforces its quota', async t => {
  const root = await scratch(t);
  setTestEnv(t, { DPM_EXECUTION_STATE_DIR: root });
  const preview = await allocatePreviewDirectory();
  const parent = join(root, 'previews-v1');
  assert.equal((await lstat(preview)).mode & 0o077, 0);
  const then = new Date(Date.now() - 11 * 60_000);
  await utimes(preview, then, then);
  const other = join(root, 'protected');
  await mkdir(other);
  await writeFile(join(other, 'user.png'), 'preserve');
  await symlink(other, join(parent, 'capture-abcd12'));
  await allocatePreviewDirectory();
  await assert.rejects(lstat(preview), { code: 'ENOENT' });
  for (let i = 0; i < 7; i++) await allocatePreviewDirectory();
  await assert.rejects(allocatePreviewDirectory(), /PREVIEW_DIRECTORY_QUOTA/);
  assert.equal(await readFile(join(other, 'user.png'), 'utf8'), 'preserve');
});

test('production MCP handler sends standard image content, cleans its file, and leaves UNKNOWN gated', async t => {
  const root = await scratch(t);
  const runner = join(root, 'osascript');
  const png = PNG.sync.write({ width: 36, height: 24, data: Buffer.alloc(36 * 24 * 4, 255) }).toString('base64');
  const fake = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
class File{
 constructor(p){this.path=p; this.exists=fs.existsSync(p);this.parent={exists:fs.existsSync(path.dirname(p))};}
 open(){return true;}
 read(){return fs.readFileSync(this.path,'utf8');}
 write(value){fs.writeFileSync(this.path,value);return true;}
 close(){return true;}
 rename(name){fs.renameSync(this.path,path.join(path.dirname(this.path),name));return true;}
}
const script=fs.readFileSync(path.join(path.dirname(process.argv[2]),'script.jsx'),'utf8');
vm.runInNewContext(${JSON.stringify(dom)}+script,{File,savePng(p){fs.writeFileSync(p,Buffer.from(${JSON.stringify(png)},'base64'));}});
`;
  await writeFile(runner, fake, { mode: 0o700 });
  setTestEnv(t, { PATH: root + ':' + process.env.PATH, DPM_EXECUTION_STATE_DIR: root, ILLUSTRATOR_MCP_TRANSPORT: 'osascript' });
  const server = createDesignProductionMcpServer();
  const client = new Client({ name: 'visual-preview-test', version: '1' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(s);
  await client.connect(c);
  const result = await client.callTool({ name: 'capture_preview', arguments: { mode: 'artboard' } });
  assert.equal(result.isError, undefined);
  const blocks = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  assert.equal(blocks[1].type, 'image');
  assert.equal(blocks[1].mimeType, 'image/png');
  const info = JSON.parse(blocks[0].text!);
  assert.equal(info.width, 36);
  assert.equal(info.height, 24);
  assert.equal(info.image_bytes, Buffer.from(blocks[1].data!, 'base64').length);
  assert.equal('path' in info, false);
  assert.deepEqual(await readdir(join(root, 'previews-v1')), []);
  const marker = JSON.stringify({ callId: randomUUID(), ownerPid: process.pid, dispatchId: null, state: 'UNKNOWN' });
  const path = join(root, 'pending.json');
  await writeFile(path, marker);
  const blocked = await client.callTool({ name: 'capture_preview', arguments: { mode: 'artboard' } });
  assert.equal(blocked.isError, true);
  assert.deepEqual(await readdir(join(root, 'previews-v1')), []);
  assert.equal(await readFile(path, 'utf8'), marker);
});
