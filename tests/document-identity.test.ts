import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDesignProductionMcpServer as createServer } from '../src/mcp/server.js';
import { DOCUMENT_IDENTITY_JSX, documentTargetMeta } from '../src/illustrator/core/ie3jp/tools/document-identity.js';
import { listDocumentsJsx } from '../src/illustrator/core/ie3jp/tools/read/list-documents.js';
import { switchDocumentJsx } from '../src/illustrator/core/ie3jp/tools/modify/switch-document.js';

const common = readFileSync(new URL('../src/illustrator/core/ie3jp/jsx/helpers/common.jsx', import.meta.url), 'utf8');
const aPath = '/qa/a/common.ai';
const bPath = '/qa/b/common.ai';

const dom = String.raw`
var app={version:"30.8.1",documents:[]}, DocumentColorSpace={RGB:1,CMYK:2};
var active=null, activations=0, writes=0;
var $={global:{}};
function document(name,path) {
  var d={name:name,saved:!!path,documentColorSpace:DocumentColorSpace.RGB,rulerUnits:1,
    artboards:[],path:{exists:!!path,fsName:path&&path.substring(0,path.lastIndexOf("/"))},
    fullName:{exists:!!path,fsName:path,parent:{fsName:path&&path.substring(0,path.lastIndexOf("/"))}}};
  d.artboards.push({artboardRect:[0,160,240,0]});
  d.artboards.getActiveArtboardIndex=function(){return 0;};
  d.activate=function(){activations++;if(!d.activationIgnored)active=d;};
  d.activeLayer={pathItems:{rectangle:function(){writes++;if(typeof onWrite==="function")return onWrite(d);
     return {uuid:"generated",typename:"PathItem",geometricBounds:[0,80,20,60]};}}};
  d.layers=[d.activeLayer];d.activeLayer.visible=true;
  Object.defineProperty(d,"pageItems",{get:function(){throw Error("unexpected page enumeration");}});
  return d;
}
var a=document("common.ai","/qa/a/common.ai"),b=document("common.ai","/qa/b/common.ai");
var u=document("Untitled",null), v=document("Untitled",null);
app.documents=[a,b,u,v]; active=a;
Object.defineProperty(app,"activeDocument",{get:function(){return active;},set:function(){throw Error("unexpected app mutation");}});
`;

function scenario() {
  const ctx = createContext({});
  runInContext(common + '\n' + dom + `
var PARAMS_PATH="params",RESULT_PATH="result",__dpmPreflight,out;
function readParamsFile(){return input;}
function writeResultFile(path,value){out=jsonStringify(value);}
`, ctx);
  const edit = (script: string) => runInContext(script, ctx, { timeout: 1500 });
  function run(jsx: string, input: object) {
    edit(`var input=JSON.parse(${JSON.stringify(JSON.stringify(input))});\n(function(){\n${jsx}\n})();`);
    return JSON.parse(edit('out'));
  }
  return {
    edit,
    list: (runtime = 'runtime-1', seed = randomUUID()) => run(listDocumentsJsx, { runtime, seed }),
    switch: (selector: object, runtime = 'runtime-1') => run(switchDocumentJsx, { runtime, selector }),
    guard: (target: object) => run(DOCUMENT_IDENTITY_JSX +
      '\nvar result=dpmActiveDocumentCheck(input,"runtime-1");writeResultFile(RESULT_PATH,result.error?result:{ok:!!result.doc});', target),
  };
}

test('lists current documents and uses separate open-instance tokens without activating or scanning objects', () => {
  const s = scenario();
  const first = s.list();
  assert.equal(first.document_count, 4);
  assert.equal(first.active_index, 0);
  assert.equal(first.active_status, 'VERIFIED');
  assert.equal(first.active_document.file_path, aPath);
  assert.equal(first.documents[2].file_path_status, 'NO_BACKING_FILE');
  assert.equal(first.documents[2].has_unsaved_changes, true);
  assert.equal(new Set(first.documents.map((doc: { document_token: string }) => doc.document_token)).size, 4);
  assert.deepEqual(s.list().documents, first.documents);
  assert.equal(s.edit('activations'), 0);
  assert.equal(s.edit('writes'), 0);
  s.edit('app.documents=[]; active=null;');
  assert.equal(s.list().active_status, 'NO_OPEN_DOCUMENT');
});

test('requires unique identities, treats index as a cross-check, and verifies activation', () => {
  const s = scenario();
  const first = s.list();
  assert.equal(s.switch({ name: 'common.ai' }).code, 'DPM_DOCUMENT_SELECTOR_AMBIGUOUS');
  assert.equal(s.switch({ name: 'common.ai', index: 1 }).code, 'DPM_DOCUMENT_SELECTOR_AMBIGUOUS');
  assert.equal(s.switch({ index: 1 }).code, 'DPM_DOCUMENT_SELECTOR_NEEDS_IDENTITY');
  assert.equal(s.switch({ file_path: bPath, index: 0 }).code, 'DPM_DOCUMENT_SELECTOR_MISMATCH');
  assert.equal(s.edit('activations'), 0);
  assert.equal(s.switch({ file_path: bPath, index: 1 }).switch_status, 'SWITCHED');
  assert.equal(s.switch({ file_path: bPath }).switch_status, 'ALREADY_ACTIVE');
  assert.equal(s.switch({ document_token: first.documents[2].document_token }).active_document.file_path, null);
  assert.equal(s.list().active_document.document_token, first.documents[2].document_token);
  s.edit('a.activationIgnored=true');
  assert.equal(s.switch({ file_path: aPath }).code, 'DPM_DOCUMENT_SWITCH_UNCONFIRMED');
});

test('referential identity survives reordering but expires after save as, reopen, Runtime or engine changes', () => {
  const s = scenario();
  const first = s.list();
  const a = first.documents[0].document_token, b = first.documents[1].document_token;
  s.edit('app.documents=[v,b,u,a]; active=b');
  assert.equal(s.switch({ document_token: a, index: 0 }).code, 'DPM_DOCUMENT_SELECTOR_MISMATCH');
  assert.equal(s.switch({ document_token: a, index: 3 }).switch_status, 'SWITCHED');
  s.edit('a.fullName.fsName="/qa/a/renamed.ai"');
  assert.equal(s.switch({ document_token: a }).code, 'DPM_DOCUMENT_TOKEN_STALE');
  s.edit(`
    var slots=$.global.__dpmOpenDocumentHandlesR4B;
    for(var p=0;p<slots.length;p++) if(slots[p].token===${JSON.stringify(b)}){
      Object.defineProperty(slots[p],"doc",{get:function(){throw Error("Error 45: closed host reference");}});
    }
    app.documents[1]=document("common.ai","/qa/b/common.ai");
  `);
  assert.equal(s.switch({ document_token: b }).code, 'DPM_DOCUMENT_TOKEN_STALE');
  assert.equal(s.switch({ file_path: bPath }).switch_status, 'SWITCHED');
  const reopened = s.list();
  assert.notEqual(reopened.active_document.document_token, b);
  assert.equal(reopened.document_count, 4);
  const next = s.list();
  assert.equal(s.switch({ document_token: next.active_document.document_token }, 'runtime-2').code, 'DPM_DOCUMENT_TOKEN_STALE');
  s.edit('$.global={};');
  assert.equal(s.switch({ document_token: next.active_document.document_token }).code, 'DPM_DOCUMENT_TOKEN_STALE');
  const expiring = s.list();
  s.edit('for(var i=0;i<$.global.__dpmOpenDocumentHandlesR4B.length;i++)$.global.__dpmOpenDocumentHandlesR4B[i].expires=0;');
  assert.equal(s.switch({ document_token: expiring.active_document.document_token }).code, 'DPM_DOCUMENT_TOKEN_STALE');
});

test('mismatch rejects before mutation even when a Runtime path target is still open', () => {
  const s = scenario();
  const first = s.list();
  s.edit('active=b;');
  assert.equal(s.guard({ document_token: first.documents[0].document_token }).code, 'DPM_DOCUMENT_TARGET_MISMATCH');
  assert.equal(s.guard({ file_path: aPath }).code, 'DPM_DOCUMENT_TARGET_MISMATCH');
  assert.deepEqual(s.guard({ file_path: bPath }), { ok: true });
  assert.equal(s.edit('activations'), 0);
  assert.equal(s.edit('writes'), 0);
});

async function mcpFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dpm-document-target-'));
  const pending = join(root, 'pending.json');
  const dispatches = join(root, 'native-count');
  const modifications = join(root, 'doc-write-proof');
  const runner = join(root, 'osascript');
  const mode = join(root, 'mode');
  const fake = `#!${process.execPath}
const fs=require('node:fs'),p=require('node:path'),vm=require('node:vm');
const root=process.env.DPM_EXECUTION_STATE_DIR;
const nfile=p.join(root,'native-count'), mode=fs.readFileSync(p.join(root,'mode'),'utf8');
const n=fs.existsSync(nfile)?Number(fs.readFileSync(nfile,'utf8'))+1:1;
fs.writeFileSync(nfile,String(n));
class File{
 constructor(f){this.path=f;}
 open(){return true;} read(){return fs.readFileSync(this.path,'utf8');}
 write(v){fs.writeFileSync(this.path,v);return true;} close(){return true;}
 rename(name){fs.renameSync(this.path,p.join(p.dirname(this.path),name));return true;}
}
const script=fs.readFileSync(p.join(p.dirname(process.argv[2]),'script.jsx'),'utf8');
const sequence=mode==='between'&&n>1?'b':mode==='wrong'?'b':'a';
vm.runInNewContext(${JSON.stringify(dom)}+'\\nactive='+sequence+';\\n'+script,{File,
 onWrite(d){fs.appendFileSync(p.join(root,'doc-write-proof'),d.fullName.fsName+'\\n');
   return {uuid:"generated",typename:"PathItem",geometricBounds:[0,80,20,60],visibleBounds:[0,80,20,60],opacity:100};}});
`;
  await writeFile(runner, fake, { mode: 0o700 });
  await writeFile(mode, 'right');
  const env = { PATH: root + ':' + process.env.PATH, DPM_EXECUTION_STATE_DIR: root, ILLUSTRATOR_MCP_TRANSPORT: 'osascript' };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const server = createServer();
  const [c, s] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'target-binding-test', version: '1' });
  t.after(async () => {
    await client.close();
    await server.close();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  await server.connect(s);
  await client.connect(c);
  return { client, mode, dispatches, modifications, pending };
}
const shape = { x: 10, y: 80, width: 20, height: 20 };

test('production MCP preflight checks again after a legitimate first coordinate probe', async t => {
  const { client, mode, dispatches, modifications } = await mcpFixture(t);
  await writeFile(mode, 'between');
  const result = await client.callTool({ name: 'create_rectangle', arguments: { ...shape, document_target: { file_path: aPath } } });
  assert.equal(result.isError, true);
  assert.match((result.content as Array<{text:string}>)[0].text, /DPM_DOCUMENT_TARGET_MISMATCH/);
  assert.equal((result._meta?.['dpm.execution'] as { outcome: string }).outcome, 'FAILED');
  assert.equal(await readFile(dispatches, 'utf8'), '2');
  await assert.rejects(readFile(modifications), { code: 'ENOENT' });
});

test('a guard rejection caught by coordinate detection cannot dispatch another stage', async t => {
  const { client, mode, dispatches, modifications } = await mcpFixture(t);
  await writeFile(mode, 'wrong');
  const result = await client.callTool({ name: 'create_rectangle', arguments: { ...shape, document_target: { file_path: aPath } } });
  assert.equal(result.isError, true);
  assert.equal(await readFile(dispatches, 'utf8'), '1');
  await assert.rejects(readFile(modifications), { code: 'ENOENT' });
});

test('positive binding and legacy active-document writes preserve the old artwork result', async t => {
  const { client, mode, modifications } = await mcpFixture(t);
  const bound = await client.callTool({ name: 'create_rectangle', arguments: { ...shape, coordinate_system: 'document' },
    _meta: { [documentTargetMeta]: { file_path: aPath } } });
  assert.ok(!bound.isError, (bound.content as Array<{text:string}>)[0].text);
  assert.equal(JSON.parse((bound.content as Array<{text:string}>)[0].text).document_target_check.scope, 'VERIFIED_PATH');
  await writeFile(mode, 'wrong');
  const legacy = await client.callTool({ name: 'create_rectangle', arguments: { ...shape, coordinate_system: 'document' } });
  assert.ok(!legacy.isError);
  assert.equal(JSON.parse((legacy.content as Array<{text:string}>)[0].text).document_target_check, undefined);
  assert.equal(await readFile(modifications, 'utf8'), aPath + '\n' + bPath + '\n');
});

test('unsupported metadata fails closed and UNKNOWN still permits only document listing', async t => {
  const { client, dispatches, modifications, pending } = await mcpFixture(t);
  const unknownTool = await client.callTool({ name: 'get_document_info', arguments: { coordinate_system: 'document' },
    _meta: { [documentTargetMeta]: { file_path: aPath } } });
  assert.match((unknownTool.content as Array<{text:string}>)[0].text, /DPM_DOCUMENT_BINDING_UNSUPPORTED/);
  await assert.rejects(readFile(dispatches), { code: 'ENOENT' });
  const marker = JSON.stringify({ callId: randomUUID(), ownerPid: process.pid, dispatchId: null, state: 'UNKNOWN' });
  await writeFile(pending, marker);
  const listed = await client.callTool({ name: 'list_documents', arguments: {} });
  assert.ok(!listed.isError);
  const blocked = await client.callTool({ name: 'switch_document', arguments: { file_path: bPath } });
  assert.match((blocked.content as Array<{text:string}>)[0].text, /DPM_WRITES_BLOCKED/);
  const prod = await client.callTool({ name: 'dpm_save_work_copy', arguments: { sessionId: randomUUID() } });
  assert.match((prod.content as Array<{text:string}>)[0].text, /DPM_WRITES_BLOCKED/);
  assert.equal(await readFile(pending, 'utf8'), marker);
  assert.equal(await readFile(dispatches, 'utf8'), '1');
  await assert.rejects(readFile(modifications), { code: 'ENOENT' });
});
