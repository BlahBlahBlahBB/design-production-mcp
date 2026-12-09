import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { register as registerStructure } from '../src/illustrator/core/ie3jp/tools/read/get-document-structure.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';
import { coordinateCall } from '../src/executor/execution-coordinator.js';
import { documentWriteTargetSchema, withDocumentBinding } from '../src/illustrator/core/ie3jp/tools/document-identity.js';
import { register as registerModifyObjects } from '../src/illustrator/core/ie3jp/tools/modify/modify-objects.js';
import { executeJsx } from '../src/illustrator/core/ie3jp/executor/jsx-runner.js';

const aPath = '/qa/a/same.ai';
const bPath = '/qa/b/same.ai';
const unique = 'aaaaaaaa-1111-4111-8111-111111111111';
const duplicate = 'bbbbbbbb-2222-4222-8222-222222222222';
const explicitCoord = { coordinate_system: 'document' };
const pathTarget = { document_target: { file_path: aPath } };
const appearance = { uuid: 'A-rect', properties: { opacity: 67 } };
const batch = { operations: [appearance, { uuid: unique, properties: { opacity: 63 } }] };
const textFrame = { x: 1, y: 2, contents: 'bound fixture' };

const dom = String.raw`
var DocumentColorSpace={RGB:1}, RulerUnits={Points:1}, TextType={POINTTEXT:1};
var app={version:'31',documents:[],get activeDocument(){return active;}}, $={global:{}};
function document(label, path) {
  var folder=path&&path.slice(0,path.lastIndexOf('/'));
  var d={label:label,name:path?'same.ai':'Untitled',typename:'Document',saved:!!path,documentColorSpace:1,rulerUnits:1,
    path:{exists:!!path,fsName:folder},fullName:{exists:!!path,fsName:path,parent:{fsName:folder},modified:new Date(1000),length:100},
    artboards:[{artboardRect:[0,80,200,0]}],pageItems:[],stories:[],activate:function(){record({kind:'activate',doc:label});active=d;}};
  d.artboards.getActiveArtboardIndex=function(){return 0;};
  var layer={name:'Fixture',typename:'Layer',parent:d,visible:true,layers:[],pageItems:d.pageItems,textFrames:{pointText:function(){
    record({kind:'create',doc:label});return add(d,'new-'+label,'','TextFrame');
  }}};
  d.layers=[layer];d.activeLayer=layer;
  // Deliberately return a cross-document proxy to exercise the ownership check.
  d.getPageItemFromUuid=function(id){record({kind:'lookup',doc:label,id:id});return d.pageItems.filter(function(item){return item.uuid===id;})[0] || allNative[id];};
  return d;
}
var allNative={};
function add(d,id,note,type,refuseOpacity) {
  var attributes={size:12}, textRange={contents:'seed',characterAttributes:attributes};
  var name=type==='TextFrame'?'text':'target';
  var item={fixtureIdentity:d.label+'|'+(id||note),uuid:id,typename:type,name:name,parent:d.activeLayer,geometricBounds:[0,40,20,20],visibleBounds:[0,40,20,20],
    kind:TextType.POINTTEXT,locked:false,hidden:false,strokeWidth:0,filled:false,stroked:false,
    textRange:textRange,textRanges:[textRange],characters:[],paragraphs:[]};
  function tracked(object,key,value,kind) {
    Object.defineProperty(object,key,{configurable:true,get:function(){return value;},set:function(next){
      record({kind:kind||key,doc:d.label,id:id||name,value:next});
      if(key==='opacity'&&refuseOpacity)throw Error('fixture rejected opacity');
      value=next;
    }});
  }
  tracked(item,'note',note);
  tracked(item,'opacity',100);
  tracked(item,'contents','seed');
  tracked(item,'strokeWidth',0);
  tracked(attributes,'underline',false);
  tracked(attributes,'size',12);
  if(id)allNative[id]=item;
  d.pageItems.push(item);
  if(type==='TextFrame')d.stories.push({characters:[],paragraphs:[],textRange:textRange});
  return item;
}
var a=document('A','/qa/a/same.ai'), b=document('B','/qa/b/same.ai'), u=document('U',null);
add(a,'A-rect','','PathItem');
add(a,'A-text','','TextFrame');
var legacy=add(a,null,'aaaaaaaa-1111-4111-8111-111111111111 note','PathItem');
add(a,null,'bbbbbbbb-2222-4222-8222-222222222222 duplicate one','PathItem').name='ambiguous';
add(a,null,'bbbbbbbb-2222-4222-8222-222222222222 duplicate two','PathItem').name='ambiguous';
add(a,'A-denied','','PathItem',true).name='denied';
add(b,'B-rect','','PathItem');
add(b,'B-text','','TextFrame');
add(b,'A-rect','','PathItem');
add(a,'A-extra','','PathItem').name='extra';
add(u,'U-rect','','PathItem');
if(mode.duplicateAfterIssuance) add(a,null,'aaaaaaaa-1111-4111-8111-111111111111 second','PathItem');
if(mode.removeLegacy || mode.replaceLegacy || mode.changeLegacy) {
  a.pageItems.splice(a.pageItems.indexOf(legacy),1);
  if(mode.replaceLegacy) add(a,null,'aaaaaaaa-1111-4111-8111-111111111111 replacement','PathItem');
  if(mode.changeLegacy) {
    // Same retained native pointer, but the legacy note identity changed externally.
    Object.defineProperty(legacy,'note',{get:function(){return "updated external note";}});
    a.pageItems.push(legacy);
  }
}
if(mode.nativeShadow) add(a,'aaaaaaaa-1111-4111-8111-111111111111','','PathItem');
if(mode.nativeReuse || mode.nativeDeleted) {
  var oldItem=a.getPageItemFromUuid('A-extra');
  a.pageItems.splice(a.pageItems.indexOf(oldItem),1);
  delete allNative['A-extra'];
  if(mode.nativeReuse) add(a,'A-extra','','PathItem').fixtureIdentity+='replaced';
}
if(mode.fallbackDuplicate) {
  a.getPageItemFromUuid=null;
  add(a,'A-extra','','PathItem').fixtureIdentity+='duplicate';
}
var documentsByLabel={A:a,B:b,U:u};
var active=documentsByLabel[mode.active||'A'];
var slots=$.global.__dpmOpenDocumentHandlesR4B=JSON.parse(previousSlots);
for(var i=0;i<slots.length;i++){
  slots[i].doc=documentsByLabel[slots[i].label];
  if(mode.expire)slots[i].expires=0;
  var old=slots[i].savedRefs;
  if(old){
    var store=slots[i].objectReferences={byHandle:{},byUuid:{},count:old.length};
    for(var j=0;j<old.length;j++){
      var entry=old[j];
      var items=slots[i].doc.pageItems;
      entry.item=items.filter(function(p){return p.fixtureIdentity===entry.itemKey;})[0];
      store.byHandle["$"+entry.handle]=entry;
      store.byUuid["$"+entry.uuid]=entry;
    }
  }
}
app.documents=mode.closed?[b,u]:[a,b,u];
if(mode.saveAs)a.fullName.fsName='/qa/a/renamed.ai';
if(mode.reopen&&stage===2){
  a=document('A_REOPENED','/qa/a/same.ai');
  add(a,'A-new','','PathItem');
  app.documents=[a,b,u]; active=a;
}
if(mode.switchAt===stage)active=b;
function persistSlots(){
  for(var i=0;i<slots.length;i++){
    var slot=slots[i], store=slot.objectReferences;
    slot.label=slot.doc.label;delete slot.doc;
    slot.savedRefs=[];
    if(store)for(var key in store.byHandle){
      var entry=store.byHandle[key];
      slot.savedRefs.push({uuid:entry.uuid,kind:entry.kind,handle:entry.handle,itemKey:entry.item?entry.item.fixtureIdentity:entry.itemKey});
    }
    delete slot.objectReferences;
  }
  return JSON.stringify(slots);
}
`;

type Outputs = { content: unknown[]; isError?: boolean; _meta?: Record<string, unknown> };
type Event = { kind: string; id?: string; doc?: string; value?: unknown };
const payload = (result: unknown) => {
  const text = ((result as Outputs).content[0] as {text:string}).text;
  try { return JSON.parse(text); } catch { return text; }
};
const outcome = (r: unknown) => ((r as Outputs)._meta?.['dpm.execution'] as {outcome?:string} | undefined)?.outcome;
const expectFailed = (r: unknown, code: RegExp) => {
  assert.equal((r as Outputs).isError, true);
  assert.match(payload(r), code);
  assert.equal(outcome(r), 'FAILED');
};

async function fixture(t: TestContext, options?: {followOn?: boolean; http?: boolean}) {
  const root = await mkdtemp(join(tmpdir(), 'dpm-r5b-fixture-'));
  const eventsPath=join(root,'events.jsonl'), modePath=join(root,'mode.json'), slotsPath=join(root,'slots.json');
  const pendingPath=join(root,'pending.json'), runner=join(root,'osascript');
  const child = `#!${process.execPath}
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const {DPM_EXECUTION_STATE_DIR:root}=process.env;
const p=(name)=>path.join(root,name);
const mode=JSON.parse(fs.readFileSync(p('mode.json')));
const events=p('events.jsonl');
const stage=fs.readFileSync(events,'utf8').split('\\n').filter(line=>line.includes('"kind":"dispatch"')).length+1;
function record(event){fs.appendFileSync(events,JSON.stringify(event)+'\\n');}
record({kind:'dispatch',stage});
if(mode.missingResult)process.exit(1);
class File{
 constructor(f){this.path=f;}
 open(){return true;} read(){return fs.readFileSync(this.path,'utf8');}
 write(v){fs.writeFileSync(this.path,v);return true;} close(){return true;}
 rename(name){
   fs.writeFileSync(p('slots.json'),vm.runInContext('persistSlots()',ctx));
   fs.renameSync(this.path,path.join(path.dirname(this.path),name));return true;
 }
}
const ctx=vm.createContext({File,record,mode,stage,previousSlots:fs.readFileSync(p('slots.json'),'utf8')});
const script=fs.readFileSync(path.join(path.dirname(process.argv[2]),'script.jsx'),'utf8');
vm.runInContext(${JSON.stringify(dom)}+'\\n'+script,ctx);
`;
  await Promise.all([
    writeFile(runner,child,{mode:0o700}), writeFile(eventsPath,''), writeFile(modePath,'{}'), writeFile(slotsPath,'[]'),
  ]);
  const env = { PATH: root + ':' + process.env.PATH, DPM_EXECUTION_STATE_DIR: root, ILLUSTRATOR_MCP_TRANSPORT: 'osascript' };
  const before = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
  Object.assign(process.env,env);
  let priorWrite: Outputs | undefined, rejectedPhases = 0;
  const server = options?.followOn
    ? new McpServer({name:'binding-fault-injection',version:'1'})
    : createDesignProductionMcpServer();
  if (options?.followOn) {
    // The tool invokes its unchanged production handler inside the coordinator.
    // Only the follow-on stages are injected so there is a boundary after writing.
    type Context = {signal: AbortSignal};
    type Handler = (input: Record<string, unknown>, context: Context) => Promise<Outputs>;
    const register = server.registerTool.bind(server) as (name: string, config: unknown, handler: Handler) => unknown;
    registerStructure(server);
    server.registerTool = ((name: string, config: unknown, handler: Handler) =>
      register(name,config,async (input,context) =>
        withDocumentBinding(documentWriteTargetSchema.parse(input.document_target), () =>
          coordinateCall(name,input,context.signal,async () => {
            priorWrite = await handler(input,context);
            for (let i=0;i<2;i++) {
              try { await executeJsx('throw Error("a rejected phase must never execute");', {}, {business: true}); }
              catch { rejectedPhases++; }
            }
            return priorWrite as Awaited<ReturnType<Parameters<typeof coordinateCall>[3]>>;
          }),true))) as typeof server.registerTool;
    registerModifyObjects(server);
  }
  const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const http=options?.http ? new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:randomUUID,enableJsonResponse:true}) : undefined;
  const overHttp=http ? new StreamableHTTPClientTransport(new URL('http://localhost/mcp'),{
    fetch: (url,options) => http.handleRequest(new Request(url,options)),
  }) : undefined;
  const client=new Client({name:'production-document-binding',version:'1'});
  t.after(async()=>{
    await client.close();
    await server.close();
    for(const [key,value] of Object.entries(before)) {
      if(value===undefined)delete process.env[key]; else process.env[key]=value;
    }
    await rm(root,{recursive:true,force:true});
  });
  await server.connect(http ?? serverTransport);
  await client.connect(overHttp ?? clientTransport);
  const call=(name:string,args:Record<string,unknown>,target?: object)=>
    client.callTool({name,arguments:args,...(target?{_meta:{'dpm.documentTarget':target}}:{})});
  const setMode=async (mode:object)=>{
    await writeFile(modePath,JSON.stringify(mode));
    await writeFile(eventsPath,'');
  };
  const events=async()=> (await readFile(eventsPath,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as Event);
  const issue=async (input:Record<string,unknown>={}) =>
    payload(await call('get_document_structure',{...explicitCoord,fields:['uuid','object_reference'],...input}));
  return {client,call,setMode,events,issue,pendingPath,followOn:()=>({priorWrite,rejectedPhases})};
}

type ProjectedRow = { uuid?: string; object_reference?: string; object_reference_status?: string };
function refs(rows: {objects: ProjectedRow[]}, ...ids:string[]) {
  return { object_references:ids.map(id=>{
    const handle=rows.objects.find(row=>row.uuid===id)?.object_reference;
    assert(handle,id+' must have a native issued reference');
    return handle;
  }) };
}
function withRefs(result: {objects: ProjectedRow[]}, args: Record<string,unknown>) {
  if (Array.isArray(args.operations)) return {...args,...refs(result,...args.operations.map(op=>op.uuid))};
  if (Array.isArray(args.uuids)) return {...args,...refs(result,...args.uuids)};
  if (typeof args.uuid==='string') return {...args,...refs(result,args.uuid)};
  return args;
}

test('each supported production handler rejects the wrong document before identity resolution or mutation',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  await f.setMode({active:'B'});
  const cases: Array<[string,Record<string,unknown>]> = [
    ['modify_object',{...appearance,...explicitCoord}],['modify_objects',{...batch,...explicitCoord}],
    ['create_text_frame',{...textFrame,...explicitCoord}],['set_typography',{all_stories:true,character:{font_size:17}}],
    ['set_typography',{uuids:['A-text'],character:{underline:true}}],
    ['find_objects',{name:'target',set_properties:{stroke_width:2}}],['set_appearance',{uuids:['A-rect'],opacity:61}],
  ];
  for(const [name,input] of cases)expectFailed(await f.call(name,{...withRefs(issued,input),...pathTarget}),/DPM_DOCUMENT_TARGET_MISMATCH/);
  assert.deepEqual((await f.events()).map(x=>x.kind),cases.map(()=> 'dispatch'));
});

test('each supported production handler writes through the pinned document and verifies without UUID note writes', async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  await f.setMode({});
  const cases: Array<[string,Record<string,unknown>]> = [
    ['modify_object',{...appearance,...explicitCoord}],['modify_objects',{...batch,...explicitCoord}],
    ['create_text_frame',{...textFrame,...explicitCoord}],['set_typography',{all_stories:true,character:{font_size:17}}],
    ['set_typography',{uuids:['A-text'],character:{underline:true}}],
    ['find_objects',{name:'target',set_properties:{stroke_width:2}}],['set_appearance',{uuids:['A-rect'],opacity:61}],
  ];
  for(const [name,input] of cases) {
    const result=await f.call(name,withRefs(issued,input),{file_path:aPath});
    assert(!result.isError && payload(result).success!==false, JSON.stringify(payload(result)));
    assert.equal(payload(result).document_target_check?.scope,'VERIFIED_PATH');
  }
  const events=await f.events();
  assert.equal(events.filter(x=>x.kind==='dispatch').length,cases.length);
  assert(events.some(x=>x.kind==='create')&&events.some(x=>x.kind==='size')&&events.some(x=>x.kind==='strokeWidth'));
  assert.equal(events.filter(x=>x.kind==='note').length,0);
  assert(events.every(x=>!x.doc||x.doc==='A'));
  const unbound=await f.setMode({active:'B'}).then(()=>f.call('modify_object',{...appearance,uuid:'B-rect',...explicitCoord}));
  assert.equal(payload(unbound).success,true);
  assert.equal(payload(unbound).document_target_check,undefined);
  assert((await f.events()).some(x=>x.doc==='B'&&x.kind==='opacity'));
});

test('bound batches reject missing, foreign and duplicate legacy UUIDs before applying any operation',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  await f.setMode({duplicateAfterIssuance:true});
  expectFailed(await f.call('modify_objects',{...explicitCoord,...pathTarget,...withRefs(issued,batch)}),/AMBIGUOUS_LEGACY_UUID/);
  await f.setMode({removeLegacy:true});
  expectFailed(await f.call('modify_objects',{...explicitCoord,...pathTarget,...withRefs(issued,batch)}),/IDENTITY_UNAVAILABLE_OR_NOT_FOUND/);
  await f.setMode({active:'B'});
  const fromB=await f.issue();
  await f.setMode({});
  const wrong={...explicitCoord,...pathTarget,operations:[appearance,{uuid:'B-rect',properties:{opacity:63}}],
    object_references:[refs(issued,appearance.uuid).object_references[0],refs(fromB,'B-rect').object_references[0]]};
  expectFailed(await f.call('modify_objects',wrong),/DPM_OBJECT_REFERENCE_SOURCE_MISMATCH/);
  expectFailed(await f.call('find_objects',{name:'ambiguous',set_properties:{stroke_width:2},...pathTarget}),/AMBIGUOUS_LEGACY_UUID/);
  assert((await f.events()).every(x=>x.kind==='dispatch'||x.kind==='lookup'));
});

test('real production tokens distinguish closed, renamed, expired, and unsaved documents',async t=>{
  const f=await fixture(t);
  const docs=payload(await f.call('list_documents',{})).documents;
  assert.notEqual(docs[0].document_token,docs[1].document_token);
  assert.equal(docs[0].name,docs[1].name);
  const target={document_target:{document_token:docs[0].document_token}};
  for(const mode of [{closed:true,active:'B'},{saveAs:true}]) {
    // Each iteration starts with a newly observed opening and its current token.
    await f.setMode({});
    const token=payload(await f.call('list_documents',{})).documents[0].document_token;
    await f.setMode(mode);
    expectFailed(await f.call('create_text_frame',{...textFrame,...explicitCoord,document_target:{document_token:token}}),/DPM_DOCUMENT_TOKEN_STALE/);
    assert.equal((await f.events()).length,1);
  }
  await f.setMode({expire:true});
  expectFailed(await f.call('create_text_frame',{...textFrame,...explicitCoord,...target}),/DPM_DOCUMENT_TOKEN_STALE/);
  await f.setMode({active:'U'});
  const unsaved=payload(await f.call('list_documents',{})).active_document;
  assert.equal(unsaved.file_path,null);
  const created=await f.call('create_text_frame',{...textFrame,...explicitCoord,document_target:{document_token:unsaved.document_token}});
  assert.equal(payload(created).uuid,'new-U');
  assert.equal(payload(created).document_target_check?.scope,'OPEN_INSTANCE');
});

test('coordinate probing is guarded and cannot follow a reopened path or a changed active document',async t=>{
  const f=await fixture(t);
  const ref=refs(await f.issue(),appearance.uuid);
  for(const [mode,code,dispatches] of [
    [{active:'B'},/DPM_DOCUMENT_TARGET_MISMATCH/,1], [{switchAt:2},/DPM_DOCUMENT_TARGET_MISMATCH/,2], [{reopen:true},/DPM_OBJECT_REFERENCE_STALE/,2],
  ] as const) {
    await f.setMode(mode);
    expectFailed(await f.call('modify_object',{...appearance,...pathTarget,...ref}),code);
    assert.deepEqual((await f.events()).map(x=>x.kind),Array(dispatches).fill('dispatch'));
  }
});

test('partial batch returns the completed target and retains write exclusion',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  await f.setMode({});
  const result=await f.call('modify_objects',{...explicitCoord,...pathTarget,...refs(issued,appearance.uuid,'A-denied'),
    operations:[appearance,{uuid:'A-denied',properties:{opacity:55}}]});
  assert.equal(outcome(result),'PARTIAL');
  assert.equal(payload(result).success_count,1);
  assert.equal(payload(result).results[0].uuid,appearance.uuid);
  assert.equal(payload(result).results[0].verified.opacity,67);
  assert.equal(JSON.parse(await readFile(f.pendingPath,'utf8')).state,'PARTIAL');
  assert.match(payload(await f.call('create_text_frame',{...textFrame,...pathTarget,...explicitCoord})),/DPM_WRITES_BLOCKED/);
  assert.equal((await f.events()).filter(x=>x.kind==='dispatch').length,1);
});

test('a post-write target rejection keeps UNKNOWN and stops later native dispatch',async t=>{
  const f=await fixture(t,{followOn:true});
  const issued=await f.issue();
  await f.setMode({switchAt:2});
  const result=await f.call('modify_objects',{...withRefs(issued,batch),...pathTarget,...explicitCoord});
  assert.equal(outcome(result),'UNKNOWN');
  assert.match(payload(result),/DPM_EXECUTION_UNKNOWN/);
  const {priorWrite,rejectedPhases}=f.followOn();
  assert.equal(payload(priorWrite!).success_count,2);
  assert.equal(rejectedPhases,2);
  const events=await f.events();
  assert.equal(events.filter(x=>x.kind==='dispatch').length,2);
  assert.equal(events.filter(x=>x.kind==='opacity'&&x.doc==='A').length,2);
  assert(events.every(x=>x.doc!=='B'));
  assert.equal(JSON.parse(await readFile(f.pendingPath,'utf8')).state,'UNKNOWN');
});

test('unsupported modes and UNKNOWN stop dispatch; pure list remains available',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  await f.setMode({});
  for(const [name,args] of [
    ['modify_objects',{operations:[{uuid:'A-text',properties:{contents:'new'}}]}],
    ['modify_object',{uuid:'A-text',properties:{font_size:20}}],
    ['set_typography',{uuids:['A-text'],character:{font_size:20}}],
  ] as const)expectFailed(await f.call(name,{...args,...pathTarget}),/DPM_DOCUMENT_BINDING_UNSUPPORTED/);
  for(const [name,args] of [
    ['find_objects',{}],['save_document',{}],['generate_template_variants',{text_bindings:[{values:['example']}]}],
    ['place_images',{placements:[{file_path:'/qa/example.png'}]}],
  ] as const) {
    const result=await f.call(name,args,{file_path:aPath});
    assert.match(payload(result),/DPM_DOCUMENT_BINDING_UNSUPPORTED/);
    const argument = await f.call(name,{...args,...pathTarget});
    assert.match(payload(argument),/DPM_DOCUMENT_BINDING_UNSUPPORTED/);
  }
  const duplicateTarget=await f.call('modify_objects',{...batch,...pathTarget,...explicitCoord},{file_path:aPath});
  assert.match(payload(duplicateTarget),/DPM_DOCUMENT_BINDING_INVALID/);
  assert.deepEqual(await f.events(),[]);
  await f.setMode({missingResult:true});
  const missing=await f.call('modify_objects',{...withRefs(issued,batch),...pathTarget,...explicitCoord});
  assert.equal(outcome(missing),'UNKNOWN');
  const marker=await readFile(f.pendingPath,'utf8');
  assert.equal(JSON.parse(marker).state,'UNKNOWN');
  assert.match(payload(await f.call('create_text_frame',{...textFrame,...pathTarget,...explicitCoord})),/DPM_WRITES_BLOCKED/);
  assert.match(payload(await f.call('dpm_save_work_copy',{sessionId:randomUUID()})),/DPM_WRITES_BLOCKED/);
  assert.equal((await f.events()).length,1);
  await f.setMode({});
  assert(payload(await f.call('list_documents',{})).documents.length > 0);
  assert.equal(await readFile(f.pendingPath,'utf8'),marker);
});

test('same native UUID in two documents has two provenance handles and neither can retarget',async t=>{
  const f=await fixture(t);
  const fromA=await f.issue();
  const aToken=payload(await f.call('list_documents',{})).active_document.document_token;
  await f.setMode({active:'B'});
  const fromB=await f.issue();
  const bToken=payload(await f.call('list_documents',{})).active_document.document_token;
  const aRef=refs(fromA,appearance.uuid),bRef=refs(fromB,appearance.uuid);
  assert.notEqual(aRef.object_references[0],bRef.object_references[0]);

  await f.setMode({});
  const targetA={document_target:{document_token:aToken,file_path:aPath}};
  expectFailed(await f.call('modify_object',{...appearance,...explicitCoord,...targetA,...bRef}),/DPM_OBJECT_REFERENCE_SOURCE_MISMATCH/);
  expectFailed(await f.call('modify_object',{...appearance,...explicitCoord,...pathTarget,...bRef}),/DPM_OBJECT_REFERENCE_SOURCE_MISMATCH/);
  assert.deepEqual(await f.events(),[{kind:'dispatch',stage:1}]);
  const valid=await f.call('modify_object',{...appearance,...explicitCoord,...targetA,...aRef});
  assert.equal(payload(valid).verified.opacity,67);
  assert.equal(payload(valid).document_target_check.scope,'OPEN_INSTANCE');
  assert.equal(payload(valid).document_target_check.object_reference_count,1);
  assert(payload(valid).document_target_check.object_reference_elapsed_ms >= 0);
  assert((await f.events()).some(e=>e.doc==='A'&&e.kind==='opacity'));
  assert(!(await f.events()).some(e=>e.doc==='B'));

  await f.setMode({active:'B'});
  expectFailed(await f.call('modify_object',{...appearance,...explicitCoord,...aRef,document_target:{document_token:bToken}}),/DPM_OBJECT_REFERENCE_SOURCE_MISMATCH/);
  assert.deepEqual(await f.events(),[]);
});

test('missing, tampered and UUID-mismatched references cannot become raw UUID writes',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  const aRef=refs(issued,appearance.uuid);
  await f.setMode({});
  const input={...appearance,...explicitCoord,...pathTarget};
  expectFailed(await f.call('modify_object',input),/DPM_OBJECT_REFERENCE_REQUIRED/);
  expectFailed(await f.call('modify_object',{...input,object_references:['invalid']}),/DPM_OBJECT_REFERENCE_INVALID/);
  const tampered=aRef.object_references[0].split('~')[0]+'~'+randomUUID();
  expectFailed(await f.call('modify_object',{...input,object_references:[tampered]}),/DPM_OBJECT_REFERENCE_INVALID/);
  expectFailed(await f.call('modify_object',{...input,...refs(issued,'A-extra')}),/DPM_OBJECT_REFERENCE_UUID_MISMATCH/);
  expectFailed(await f.call('modify_objects',{...batch,...explicitCoord,...pathTarget,...aRef}),/DPM_OBJECT_REFERENCE_COUNT_MISMATCH/);
  assert((await f.events()).every(event=>event.kind==='dispatch'));
});

test('reference re-resolution rejects legacy reassignment, native shadowing, loss and simulated ID reuse',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  assert.equal(issued.objects.filter((row:ProjectedRow)=>row.uuid===duplicate).length,2);
  assert(issued.objects.filter((row:ProjectedRow)=>row.uuid===duplicate)
    .every((row:ProjectedRow)=>row.object_reference_status==='AMBIGUOUS_LEGACY_UUID'&&!row.object_reference));
  for(const [id,mode,code] of [
    [unique,{replaceLegacy:true},/DPM_OBJECT_REFERENCE_STALE/],
    [unique,{changeLegacy:true},/IDENTITY_UNAVAILABLE_OR_NOT_FOUND/],
    [unique,{nativeShadow:true},/DPM_OBJECT_REFERENCE_STALE/],
    ['A-extra',{nativeDeleted:true},/IDENTITY_UNAVAILABLE_OR_NOT_FOUND/],
    ['A-extra',{nativeReuse:true},/DPM_OBJECT_REFERENCE_STALE/],
    ['A-extra',{fallbackDuplicate:true},/AMBIGUOUS_NATIVE_UUID/],
  ] as const) {
    await f.setMode(mode);
    expectFailed(await f.call('modify_object',{...appearance,uuid:id,...explicitCoord,...pathTarget,...refs(issued,id)}),code);
    assert((await f.events()).every(event=>event.kind==='dispatch'||event.kind==='lookup'));
  }
});

test('reference lifetimes follow native slot expiration, Save As and a new Runtime process',async t=>{
  const f=await fixture(t);
  const issued=await f.issue();
  const args={...appearance,...explicitCoord,...pathTarget,...refs(issued,appearance.uuid)};
  const stateDir=f.pendingPath.slice(0,-'/pending.json'.length);
  const restarted=new Client({name:'new-runtime',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,
    args:[fileURLToPath(new URL('../src/mcp/stdio.js',import.meta.url))],cwd:stateDir,
    env:{PATH:process.env.PATH!,DPM_EXECUTION_STATE_DIR:stateDir,ILLUSTRATOR_MCP_TRANSPORT:'osascript'}});
  await f.setMode({});
  try {
    await restarted.connect(transport);
    expectFailed(await restarted.callTool({name:'modify_object',arguments:args}),/DPM_OBJECT_REFERENCE_STALE/);
  } finally {
    await restarted.close();
  }
  assert.deepEqual(await f.events(),[{kind:'dispatch',stage:1}]);
  await f.setMode({saveAs:true});
  expectFailed(await f.call('modify_object',{...args,document_target:{file_path:'/qa/a/renamed.ai'}}),/DPM_OBJECT_REFERENCE_STALE/);
  await f.setMode({expire:true});
  expectFailed(await f.call('modify_object',args),/DPM_OBJECT_REFERENCE_STALE/);
  assert.deepEqual(await f.events(),[{kind:'dispatch',stage:1}]);
});

test('discovery pagination issues references per returned row and remains read-only under UNKNOWN',async t=>{
  const f=await fixture(t);
  const marker=JSON.stringify({callId:randomUUID(),ownerPid:process.pid,dispatchId:null,state:'UNKNOWN'});
  await writeFile(f.pendingPath,marker);
  const first=await f.issue({limit:2});
  assert.equal(first.status,'TRUNCATED');
  assert(first.next_cursor);
  const second=await f.issue({limit:2,cursor:first.next_cursor});
  assert.equal(second.replayed_count,2);
  assert(second.objects.some((row:ProjectedRow)=>row.object_reference_status==='ISSUED'));
  const incompatible=await f.issue({uuids:[appearance.uuid]});
  assert.equal(incompatible.code,'OBJECT_REFERENCE_REQUIRES_DISCOVERY');
  const incompatibleBounds=await f.issue({fields:['geometric_bounds','object_reference'],uuids:[appearance.uuid]});
  assert.equal(incompatibleBounds.code,'OBJECT_REFERENCE_REQUIRES_DISCOVERY');
  assert.equal(await readFile(f.pendingPath,'utf8'),marker);
  await f.setMode({closed:true,active:'B'});
  const independent=await f.issue();
  assert(refs(independent,appearance.uuid));
  assert((await f.events()).every(event=>event.kind==='dispatch'));
});

test('HTTP tooling preserves raw safety fields and isolates concurrent MCP requests',async t=>{
  const f=await fixture(t,{http:true});
  const issued=await f.issue();
  const aRef=refs(issued,appearance.uuid);
  const input={...appearance,...explicitCoord,...pathTarget,...aRef};
  await f.setMode({});
  const simultaneous=await Promise.all([
    f.call('save_document',pathTarget),
    f.call('create_text_frame',{...textFrame,...aRef,...pathTarget,...explicitCoord}),
    f.call('modify_object',input,{file_path:bPath}),
    f.call('modify_object',{...appearance,...explicitCoord,...aRef}),
    f.client.callTool({name:'modify_object',arguments:{...appearance,...explicitCoord},_meta:{'dpm.objectReferences':aRef.object_references}}),
    f.call('list_documents',{}),
  ]);
  assert.match(payload(simultaneous[0]),/DPM_DOCUMENT_BINDING_UNSUPPORTED/);
  assert.match(payload(simultaneous[1]),/DPM_OBJECT_REFERENCE_BINDING_UNSUPPORTED/);
  assert.match(payload(simultaneous[2]),/DPM_DOCUMENT_BINDING_INVALID/);
  assert.match(payload(simultaneous[3]),/DPM_OBJECT_REFERENCE_BINDING_UNSUPPORTED/);
  assert.match(payload(simultaneous[4]),/DPM_OBJECT_REFERENCE_ARGUMENT_REQUIRED/);
  assert.equal(payload(simultaneous[5]).active_document.file_path,aPath);
  assert.deepEqual(await f.events(),[{kind:'dispatch',stage:1}]);
  const valid=await f.call('modify_object',{...appearance,...explicitCoord,...aRef},{file_path:aPath});
  assert.equal(payload(valid).verified.opacity,67);
});
