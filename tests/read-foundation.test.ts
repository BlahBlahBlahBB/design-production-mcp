import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';

const legacy = '12345678-1234-1234-1234-123456789abc';

/** Run the Runtime's actual transported JSX in an ES3-constrained Illustrator DOM fixture. */
const fakeIllustrator = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const spec = JSON.parse(fs.readFileSync(process.env.DPM_TEST_DOM, 'utf8'));

function File(file) { this.path=file; this.fsName=file; }
File.prototype.open=function(mode) { this.mode=mode; return true; };
File.prototype.read=function() { return fs.readFileSync(this.path,'utf8'); };
File.prototype.write=function(data) { fs.writeFileSync(this.path,data); return true; };
File.prototype.close=function() { return true; };
File.prototype.rename=function(name) { fs.renameSync(this.path,path.join(path.dirname(this.path),name)); return true; };

function guarded(obj, property, get) {
  Object.defineProperty(obj,property,{get,set() {
    fs.appendFileSync(process.env.DPM_TEST_WRITES,property+'\n');
    throw Error('Read attempted to write '+property);
  }});
}
function node(parent, tags) {
  const { name, uuid, note, x=10, broken, type='PathItem', hidden=false, locked=false }=tags;
  const item={parent,typename:type,zOrderPosition:1,filled:false,stroked:false,opacity:100,clipped:tags.clipped===true,
    fillOverprint:tags.fillOverprint===true,strokeOverprint:false,strokeWidth:1,strokeDashes:[],closed:true,
    pathPoints:[],matrix:{mValueA:1,mValueB:0,mValueC:0,mValueD:1},direct:[]};
  for (const [key,value] of Object.entries({name,note,uuid,hidden,locked,selected:tags.selected===true})) {
    guarded(item,key,()=>value);
  }
  guarded(item,'geometricBounds',()=>{
    if (broken==='bounds') throw Error('bounds failed');
    return [x,80,x+5,75];
  });
  if (type==='GroupItem') guarded(item,'pageItems',()=>{
    if (broken==='children') throw Error('children failed');
    return item.direct;
  });
  return item;
}
const layer={typename:'Layer',name:'top',visible:true,locked:false,zOrderPosition:1,layers:[]};
const sub={typename:'Layer',name:'nested layer',visible:false,locked:true,zOrderPosition:1,layers:[]};
layer.layers.push(sub);
const a=node(layer,{name:'native',uuid:'native-id',note:'unchanged text',selected:true,fillOverprint:true});
const b=node(layer,{name:'legacy',note:spec.legacy});
const c=node(layer,{name:'missing-id'});
const g=node(layer,{name:'clipping group',uuid:'group-id',type:'GroupItem',clipped:true});
const nested=node(g,{name:'nested child',uuid:'child-id',hidden:true});
g.direct=[nested];
const e=node(layer,{name:'empty group',uuid:'empty-id',type:'GroupItem'});
e.direct=[];
const off=node(sub,{name:'second artboard',uuid:'second-id',locked:true,x:120});
sub.pageItems=[off];
layer.pageItems=[a,b,c,g,nested,e,off]; // Aggregate exposure also includes nested objects.
if (spec.duplicateLegacy) layer.pageItems.push(node(layer,{name:'legacy-duplicate',note:spec.legacy}));
if (spec.reordered) layer.pageItems.splice(0,2,b,a);
if (spec.broken) layer.pageItems.push(node(layer,{name:'broken',uuid:'broken-id',type:'GroupItem',broken:'children'}));
if (spec.badBounds) layer.pageItems.push(node(layer,{name:'unreadable',uuid:'unreadable-id',broken:'bounds'}));
if (spec.offArtboard) layer.pageItems.push(node(layer,{name:'off artboard',uuid:'off-id',x:240}));
const all=layer.pageItems.slice();
const placed=node(layer,{name:'placed-test-image',uuid:spec.assets?'placed-id':undefined,type:'PlacedItem'});
placed.file={fsName:'/fixture/image.png'};
const raster=node(layer,{name:'raster-test-image',uuid:'raster-id',type:'RasterItem'});
raster.embedded=true; raster.width=4; raster.height=3; raster.imageColorSpace='RGB';
const symbolItem=node(layer,{name:'symbol-test',uuid:'symbol-id',type:'SymbolItem'});
symbolItem.symbol={name:'fixture-symbol'};
const artboards=[{name:'one',artboardRect:[0,100,100,0]},{name:'two',artboardRect:[110,100,210,0]}];
artboards.getActiveArtboardIndex=()=>spec.activeArtboard||0;
artboards.setActiveArtboardIndex=()=>{ throw Error('unexpected activation') };
const doc={layers:[layer],artboards,pageItems:all,saved:!spec.dirty,
  pathItems:all.filter(o=>o.typename==='PathItem'),textFrames:[],meshItems:spec.assets?[c]:[],swatches:[],gradients:[],patterns:[],spots:[],
  groupItems:[g,e],compoundPathItems:[],placedItems:[],rasterItems:[],symbolItems:[],symbols:[],
  documentColorSpace:'RGB',
  fullName:{fsName:spec.doc||'/fixture/synthetic.ai',exists:true,modified:new Date(spec.modified||1234),length:4096},
  getPageItemFromUuid(id){ if (!spec.withoutNativeLookup) return all.find(o=>o.uuid===id); },
  save(){ throw Error('unexpected save') }};
if(spec.assets){doc.placedItems=[placed];doc.rasterItems=[raster];doc.symbolItems=[symbolItem];doc.symbols=[{name:'fixture-symbol'}];}
guarded(doc,'selection',()=>spec.selectionAll ? [a,b,c] : [a]);
const app={version:'30.8.1',documents:[doc]};
guarded(app,'activeDocument',()=>doc);
const context=vm.createContext({app,File,
  DocumentColorSpace:{CMYK:'CMYK'},ImageColorSpace:{RGB:'RGB',CMYK:'CMYK',Grayscale:'Grayscale'},
  BlendModes:{NORMAL:0,MULTIPLY:1,SCREEN:2,OVERLAY:3,SOFTLIGHT:4,HARDLIGHT:5,COLORDODGE:6,COLORBURN:7,DARKEN:8,LIGHTEN:9,DIFFERENCE:10,EXCLUSION:11,HUE:12,SATURATIONBLEND:13,COLORBLEND:14,LUMINOSITY:15},
  SpotColorKind:{SpotCMYK:0,SpotRGB:1,SpotLAB:2},StrokeCap:{BUTTENDCAP:0,ROUNDENDCAP:1,PROJECTINGENDCAP:2},
  StrokeJoin:{MITERENDJOIN:0,ROUNDENDJOIN:1,BEVELENDJOIN:2},PointType:{SMOOTH:0,CORNER:1}});
vm.runInContext('Array.prototype.indexOf=undefined;',context);
const script=fs.readFileSync(path.join(path.dirname(process.argv[2]),'script.jsx'),'utf8');
vm.runInContext(script,context,{timeout:2000});
`;

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dpm-read-foundation-'));
  const state = join(root, 'state');
  const runner = join(root, 'osascript');
  const plan = join(root, 'fixture.json');
  const writes = join(root, 'write-attempts');
  await mkdir(state, { mode: 0o700 });
  await writeFile(runner, '#!' + process.execPath + '\n' + fakeIllustrator, { mode: 0o700 });
  const env = { PATH: root + ':' + process.env.PATH, DPM_EXECUTION_STATE_DIR: state,
    ILLUSTRATOR_MCP_TRANSPORT: 'osascript', DPM_TEST_DOM: plan, DPM_TEST_WRITES: writes };
  const initial = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const server = createDesignProductionMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'read-foundation-test', version: '1' });
  t.after(async () => {
    await client.close();
    await server.close();
    for (const [key,value] of Object.entries(initial)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await assert.rejects(readFile(writes), { code: 'ENOENT' });
    await rm(root, { recursive: true, force: true });
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const set = (options: Record<string, unknown> = {}) => writeFile(plan, JSON.stringify({ legacy, ...options }));
  await set();
  async function call(name: string, args: Record<string, unknown> = {}) {
    const reply = await client.callTool({ name, arguments: args });
    const content = (reply.content as Array<{ text: string }>)[0].text;
    if (reply.isError) return { error: content };
    return JSON.parse(content);
  }
  return { call, set, state, writes };
}

test('legacy shape and all identity modes are read-only through the actual bridge', async t => {
  const { call, set } = await fixture(t);
  const result = await call('get_document_structure', { coordinate_system: 'document' });
  const leading = result.layers[0].children;
  assert.deepEqual(leading.slice(0, 3).map((row: { uuid: string; identity_status: string }) => [row.uuid, row.identity_status]), [
    ['native-id', 'NATIVE'], [legacy, 'LEGACY'], [null, 'UNAVAILABLE'],
  ]);
  assert.equal(result.status, 'COMPLETE');
  await set({ withoutNativeLookup: true });
  const appearance = await call('get_visual_appearance', { uuids: ['native-id', legacy] });
  assert.equal(appearance.status, 'COMPLETE');
  assert.deepEqual(appearance.results.map((r: { uuid: string }) => r.uuid), ['native-id', legacy]);
  const target = await call('get_document_structure', { uuids: [legacy, legacy], fields: ['name'], coordinate_system: 'document' });
  assert.equal(target.returned_object_count, 1);
  assert.equal(target.objects[0].name, 'legacy');
  assert.equal(Object.hasOwn(target.objects[0], 'bounds'), false);
});
test('ten hardened readers execute actual handlers and JSX across identity modes without writes', async t => {
  const { call, set, writes } = await fixture(t);
  await set({ assets: true, duplicateLegacy: true, selectionAll: true });
  const calls = [
    ['check_contrast', { auto_detect: true }],
    ['get_colors', { include_swatches: false, include_used_colors: true }],
    ['get_effects', { selection_only: true }],
    ['get_groups', { depth: 3 }],
    ['get_images', {}],
    ['get_layers', { include_sublayers: true, include_items: true, coordinate_system: 'document' }],
    ['get_overprint_info', {}],
    ['get_path_items', { selection_only: true, coordinate_system: 'document' }],
    ['get_selection', {}],
    ['get_symbols', { coordinate_system: 'document' }],
  ] as const;
  const results = new Map<string, any>();
  for (const [name, args] of calls) {
    const result = await call(name, args as Record<string, unknown>);
    assert.equal(result.error, undefined, `${name}: ${JSON.stringify(result)}`);
    results.set(name, result);
  }
  const selectionRows = results.get('get_selection').items;
  assert.deepEqual(selectionRows.slice(0, 3).map((row: { uuid: string | null }) => row.uuid), [
    'native-id', legacy, null,
  ]);
  assert.equal(results.get('get_images').images.find((row: { type: string }) => row.type === 'linked').uuid, 'placed-id');
  assert.equal(results.get('get_images').images.find((row: { type: string }) => row.type === 'embedded').uuid, 'raster-id');
  assert.equal(results.get('get_symbols').instances[0].uuid, 'symbol-id');
  assert.deepEqual(results.get('get_colors').meshGradient.meshItemUUIDs, [null]);
  assert.ok(results.get('get_overprint_info').overprintCount > 0);
  await assert.rejects(readFile(writes), { code: 'ENOENT' });
});
test('get_effects target lookup supports native and unique legacy IDs and rejects duplicate legacy IDs', async t => {
  const { call, set, writes } = await fixture(t);
  const native = await call('get_effects', { target: 'native-id' });
  assert.equal(native.error, undefined, JSON.stringify(native));
  assert.equal(native.items[0].uuid, 'native-id');
  const old = await call('get_effects', { target: legacy });
  assert.equal(old.error, undefined, JSON.stringify(old));
  assert.equal(old.items[0].uuid, legacy);
  const missing = await call('get_effects', { target: 'missing-target' });
  assert.match(missing.error, /IDENTITY_UNAVAILABLE_OR_NOT_FOUND/);
  await set({ duplicateLegacy: true });
  const ambiguous = await call('get_effects', { target: legacy });
  assert.match(ambiguous.error, /AMBIGUOUS_LEGACY_UUID/);
  await assert.rejects(readFile(writes), { code: 'ENOENT' });
});
test('reconstructs a clipped and nested tree across bounded pages without duplicate locations or objects', async t => {
  const { call } = await fixture(t);
  const args = { limit: 2, scan_limit: 4, coordinate_system: 'document', fields: ['uuid', 'name', 'clipped'] };
  const rows = [];
  let cursor: string | undefined;
  let last;
  for (let i=0; i<10; i++) {
    last = await call('get_document_structure', cursor ? { ...args, cursor } : args);
    assert.ok(['TRUNCATED', 'COMPLETE'].includes(last.status), JSON.stringify(last));
    assert.ok(last.returned_count <= 2);
    assert.ok(last.traversed_count - last.replayed_count <= 4);
    rows.push(...last.objects);
    cursor = last.next_cursor;
    if (!cursor) break;
  }
  assert.equal(last.status, 'COMPLETE');
  assert.deepEqual(rows.filter(r => r.kind === 'object').map(r => r.name), [
    'native', 'legacy', 'missing-id', 'clipping group', 'nested child', 'empty group', 'second artboard',
  ]);
  assert.equal(rows.find(r => r.name === 'clipping group').clipped, true);
  assert.equal(rows.find(r => r.name === 'empty group').children_status, 'EMPTY');
  assert.equal(rows.find(r => r.name === 'nested child').parent_location, rows.find(r => r.name === 'clipping group').location);
  assert.equal(new Set(rows.map(r => r.location)).size, rows.length);
});
test('reports depth, scan, unavailable children and partial property failures separately', async t => {
  const { call, set } = await fixture(t);
  const shallow = await call('get_document_structure', { depth: 1, limit: 100, coordinate_system: 'document' });
  assert.equal(shallow.status, 'TRUNCATED');
  assert.equal(shallow.depth_limited, true);
  assert.equal(shallow.next_cursor, null);
  await set({ broken: true, badBounds: true });
  const read = await call('get_document_structure', { limit: 100, coordinate_system: 'document' });
  assert.equal(read.status, 'PARTIAL');
  assert.equal(read.objects.find((r: { name: string }) => r.name === 'empty group').children_status, 'EMPTY');
  assert.equal(read.objects.find((r: { name: string }) => r.name === 'broken').children_status, 'UNAVAILABLE');
  assert.deepEqual(read.unread_ranges.map((r: { code: string }) => r.code), ['ITEM_COLLECTION_UNAVAILABLE', 'OBJECT_READ_FAILED']);
  const scan = await call('find_objects', { name: 'no-match', scan_limit: 2 });
  assert.equal(scan.status, 'TRUNCATED');
  assert.equal(scan.returned_count, 0);
  assert.equal(scan.remaining_results, true);
  assert.equal(scan.traversed_count, 2);
});
test('rejects tampered, expired, mismatched, dirty, reordered and changed-document cursors', async t => {
  const { call, set } = await fixture(t);
  const args = { limit: 2, coordinate_system: 'document', fields: ['uuid', 'name'] };
  const first = await call('get_document_structure', args);
  const cursor: string = first.next_cursor;
  assert.ok(cursor);
  assert.equal((await call('get_document_structure', { ...args, limit: 3, cursor })).code, 'INVALID_READ_CURSOR');
  assert.equal((await call('get_document_structure', { ...args, cursor: (cursor[0] === 'A' ? 'B' : 'A') + cursor.slice(1) })).code, 'INVALID_READ_CURSOR');
  for (const changed of [{ dirty: true }, { doc: '/fixture/different.ai' }, { modified: 9999 }, { reordered: true }]) {
    await set(changed);
    const resumed = await call('get_document_structure', { ...args, cursor });
    assert.equal(resumed.code, 'STALE_READ_CURSOR', JSON.stringify(resumed));
    assert.equal(resumed.returned_count, 0);
  }
  await set({ dirty: true });
  const dirty = await call('get_document_structure', args);
  assert.equal(dirty.continuation_unavailable, 'DOCUMENT_MUST_BE_SAVED');
  assert.equal(dirty.next_cursor, null);
  const originalNow = Date.now;
  const expiry = t.mock.method(Date, 'now', () => originalNow() + 16 * 60_000);
  try {
    assert.equal((await call('get_document_structure', { ...args,cursor })).code, 'INVALID_READ_CURSOR');
  } finally {
    expiry.mock.restore();
  }
});
test('find query and observe preserve artboard scope and hidden, locked and selected state', async t => {
  const { call } = await fixture(t);
  const found = await call('find_objects', { artboard_index: 1, scope: 'document-tree', return_fields: ['name'] });
  assert.deepEqual(found.objects, [{ name: 'second artboard' }]);
  const observed = await call('observe_artwork', { artboard_index: 1, limit: 20 });
  assert.equal(observed.coordinateSystem, 'document');
  assert.equal(observed.roots[0].visible, false);
  assert.equal(observed.roots[0].locked, true);
  const first = await call('observe_artwork', { artboard_index: 0, limit: 20 });
  assert.equal(first.roots.some((r: { selected: boolean }) => r.selected),true);
  assert.equal(first.roots.some((r: { name: string }) => r.name === 'nested child'),false);
});
test('reports the actual artboard-relative or document-relative reference for web bounds', async t => {
  const { call, set } = await fixture(t);
  await set({ offArtboard: true });
  const projected = await call('get_document_structure', { uuids: ['second-id','off-id'], fields: ['bounds'], coordinate_system: 'artboard-web' });
  assert.deepEqual(projected.objects.map((r: { bounds_space: string; bounds_artboard_index: number }) =>
    [r.bounds_space,r.bounds_artboard_index]), [['artboard-web',1],['document-web',null]]);
  const found = await call('find_objects', { name: 'off artboard', return_fields: ['bounds'] });
  assert.equal(found.objects[0].bounds_space, 'document-web');
  assert.equal(found.objects[0].bounds_artboard_index,null);
});
test('UNKNOWN allows only proven reads, keeps its marker and prevents find mutation', async t => {
  const { call, state } = await fixture(t);
  const marker = JSON.stringify({ callId: randomUUID(), ownerPid: process.pid, dispatchId: null, state: 'UNKNOWN' });
  const pending = join(state, 'pending.json');
  await writeFile(pending, marker);
  assert.equal((await call('observe_artwork')).status, 'COMPLETE');
  assert.equal((await call('find_objects', { limit: 1 })).status, 'TRUNCATED');
  assert.equal((await call('get_document_structure', { coordinate_system: 'document' })).status, 'COMPLETE');
  assert.equal((await call('get_visual_appearance', { uuids: ['native-id'] })).status, 'COMPLETE');
  assert.match((await call('find_objects', { name: 'native', set_properties: { stroke_width: 2 } })).error, /DPM_WRITES_BLOCKED/);
  assert.equal(await readFile(pending, 'utf8'), marker);
});
