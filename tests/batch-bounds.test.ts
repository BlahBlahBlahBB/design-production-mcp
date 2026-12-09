import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BATCH_BOUNDS_JSX, validateBatchBoundsOptions } from '../src/illustrator/core/ie3jp/tools/read/batch-bounds.js';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';

const common = readFileSync(new URL('../src/illustrator/core/ie3jp/jsx/helpers/common.jsx', import.meta.url), 'utf8');
const legacy = '11111111-2222-4333-8444-555555555555';
const dual = ['geometric_bounds', 'visible_bounds'];

function run(
  uuids: string[], setup = '', options: { fields?: string[]; coordinate_system?: string; scan_limit?: number } = {},
) {
  const input = { uuids, fields: dual, coordinate_system: 'document', ...options };
  const output = runInNewContext(common + `
    var guards=0, out, PARAMS_PATH="params", RESULT_PATH="result";
    function readParamsFile(){return input;}
    function writeResultFile(_,value){out=jsonStringify(value);}
    function shape(uuid,bounds,visible,note) {
      var item={uuid:uuid,typename:"PathItem",geometricBounds:bounds,visibleBounds:visible};
      Object.defineProperty(item,"note",{get:function(){return note || "";},set:function(){throw Error("write note");}});
      return item;
    }
    var a=shape("a",[531,270,579,270],[531,275,579,265]);
    var off=shape("off",[-70,-11,-60,-21],[-70,-11,-60,-21]);
    var cross=shape("cross",[50,280,716,128],[50,280,716,128]);
    var point=shape("point",[10,20,10,20],[10,20,10,20]);
    var reversed=shape("reverse",[8,20,2,30],[1,40,10,11]);
    var unreadable=shape("unreadable",null,[10,40,15,35]);
    Object.defineProperty(unreadable,"geometricBounds",{get:function(){throw Error("native");}});
    var invalid=shape("invalid",[null,50,10,40],[1,90,1,28]);
    var alias=shape("",[40,100,40,80],[35,100,45,80],legacy);
    var group=shape("empty",[0,0,0,0],[0,0,0,0]);group.typename="GroupItem";group.clipped=false;group.pageItems=[];
    var items=[a,off,cross,point,reversed,unreadable,invalid,alias,group];
    var doc={artboards:[{artboardRect:[0,320,420,0]},{artboardRect:[500,280,860,-40]}],scaleFactor:1,
      getPageItemFromUuid:function(id){for (var i=0;i<items.length;i++) if (items[i].uuid===id) return items[i];return null;},
      get pageItems(){guards++;return items;}};
    var app={version:"30.8.1",documents:[doc],get activeDocument(){return doc;}};
    var CoordinateSystem={DOCUMENTCOORDINATESYSTEM:1,ARTBOARDCOORDINATESYSTEM:2};
    app.coordinateSystem=1;
    ${setup}
    (function(){${BATCH_BOUNDS_JSX}}());
    JSON.stringify({docReads:guards,result:JSON.parse(out)})
  `, { input, legacy }, { timeout: 1500 });
  return JSON.parse(output);
}

test('batch preserves both native tuples and zero geometry with a positive stroke extent', () => {
  const { result, docReads } = run(['a', 'point', 'empty']);
  const [line, point, emptyGroup] = result.objects;
  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.returned_count, 3);
  assert.equal(docReads, 0);
  assert.deepEqual(result.stats, { target_lookup_count: 3, native_lookup_count: 3, fallback_objects_inspected: 0, geometricBounds: 3, visibleBounds: 3 });
  assert.deepEqual(line.geometric_bounds.native_document_bounds, [531, 270, 579, 270]);
  assert.deepEqual(line.geometric_bounds.normalized_bounds, { x: 531, y: 270, width: 48, height: 0 });
  assert.deepEqual(line.geometric_bounds.degenerate_axes, ['height']);
  assert.equal(line.layout_area_check, 'NOT_POSITIVE_OR_REVERSED');
  assert.equal(line.visible_bounds.normalized_bounds.height, 10);
  assert.equal(line.mutation_eligibility, 'NOT_EVALUATED');
  assert.deepEqual(point.geometric_bounds.degenerate_axes, ['width', 'height']);
  assert.equal(emptyGroup.type, 'group');
  assert.equal(emptyGroup.group_contents, 'EMPTY');
});

test('verifies anomalous GroupItem wrappers once against the native collection', () => {
  const setup = `
    var placed=shape("placed",[1,5,3,2],[1,5,3,2]);placed.typename="PlacedItem";
    var compound=shape("compound",[3,10,8,6],[3,10,8,6]);compound.typename="CompoundPathItem";
    items.push(placed,compound);
    var realLookup=doc.getPageItemFromUuid;
    doc.getPageItemFromUuid=function(id){
      var p=realLookup(id); if (p !== placed && p !== compound) return p;
      var alias=shape(id,p.geometricBounds,p.visibleBounds);alias.typename="GroupItem";
      Object.defineProperty(alias,"clipped",{get:function(){throw Error("invalid group wrapper");}});
      return alias;
    };
  `;
  const resolved = run(['placed', 'compound', 'empty'], setup);
  assert.deepEqual(resolved.result.objects.map(({ type }: { type: string }) => type), ['image', 'compound-path', 'group']);
  assert.equal(resolved.docReads, 1);
  const limited = run(['placed'], setup, { scan_limit: 1 }).result;
  assert.equal(limited.status, 'PARTIAL');
  assert.equal(limited.objects[0].type, null);
  assert.equal(limited.objects[0].visible_bounds.status, 'COMPLETE');
  assert.equal(limited.failed_objects[0].reasons.type, 'UUID_LOOKUP_BUDGET_EXCEEDED');
});

test('artboard-web keeps the same reference for both bounds and reports outside-document coordinates', () => {
  const { result } = run(['a', 'off', 'cross'], '', { coordinate_system: 'artboard-web' });
  const [line, off, cross] = result.objects;
  assert.equal(line.object_artboard_index, 1);
  assert.equal(line.bounds_artboard_index, 1);
  assert.deepEqual(line.visible_bounds.normalized_bounds, { x: 31, y: 5, width: 48, height: 10 });
  assert.equal(off.object_artboard_index, null);
  assert.equal(off.bounds_space, 'document-web');
  assert.deepEqual(off.geometric_bounds.normalized_bounds, { x: -70, y: 11, width: 10, height: 10 });
  assert.equal(cross.object_artboard_index, 0);
});

test('keeps earlier success, reports legacy alias, duplicate and malformed or inaccessible bounds separately', () => {
  const { result, docReads } = run(['a', 'a', 'absent', legacy, 'reverse', 'unreadable', 'invalid'], '', { coordinate_system: 'artboard-web' });
  const [, alias, reversed, unavailable, vertical] = result.objects;
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.duplicates_ignored, 1);
  assert.equal(docReads, 1);
  assert.equal(alias.uuid, legacy);
  assert.equal(alias.identity_status, 'LEGACY');
  assert.equal(reversed.geometric_bounds.normalization, 'MIN_MAX');
  assert.equal(reversed.geometric_bounds.bounds_validity, 'REVERSED');
  assert.deepEqual(reversed.geometric_bounds.native_document_bounds, [8, 20, 2, 30]);
  assert.deepEqual(unavailable.geometric_bounds, { status: 'UNAVAILABLE', code: 'NATIVE_BOUNDS_READ_FAILED' });
  assert.equal(unavailable.bounds_space, 'document');
  assert.equal(vertical.visible_bounds.normalized_bounds.width, 0);
  assert.equal(result.failed_objects[0].reasons.identity, 'IDENTITY_UNAVAILABLE_OR_NOT_FOUND');
  assert.equal(result.failed_objects[2].reasons.geometric_bounds, 'NATIVE_BOUNDS_INVALID');
});

test('lookup budget and ambiguous legacy IDs fail closed, while other UUIDs still use direct resolution', () => {
  const limited = run([legacy, 'absent', 'a'], '', { scan_limit: 1 });
  assert.equal(limited.docReads, 1);
  assert.equal(limited.result.status, 'PARTIAL');
  assert.equal(limited.result.failed_objects[0].reasons.identity, 'UUID_LOOKUP_BUDGET_EXCEEDED');
  assert.equal(limited.result.failed_objects[1].reasons.identity, 'UUID_LOOKUP_BUDGET_EXCEEDED');
  assert.equal(limited.result.objects[0].uuid, 'a');
  const ambiguous = run([legacy], 'items.push(shape("",[10,20,12,17],[10,20,12,17],legacy));').result;
  assert.equal(ambiguous.status, 'UNAVAILABLE');
  assert.equal(ambiguous.failed_objects[0].reasons.identity, 'AMBIGUOUS_LEGACY_UUID');
});

test('single projection stays bounded, respects the native coordinate guard and uses the bound document', () => {
  const unavailable = run(['a'], 'doc.scaleFactor=10;').result;
  assert.equal(unavailable.code, 'BATCH_BOUNDS_NATIVE_COORDINATE_CONTEXT_UNSUPPORTED');
  assert.equal(unavailable.stats.target_lookup_count, 0);
  assert.equal(run(['a'], 'app.coordinateSystem=2;').result.status, 'UNAVAILABLE');
  const { result } = run(['a'], 'var __dpmBoundDocument=doc;doc={};', { fields: ['geometric_bounds'] });
  assert.equal(result.objects[0].uuid, 'a');
  assert.equal(result.objects[0].visible_bounds, undefined);
  assert.equal(result.stats.visibleBounds, 0);
  const visibleOnly = run(['unreadable'], '', { fields: ['visible_bounds'], coordinate_system: 'artboard-web' }).result;
  assert.equal(visibleOnly.status, 'PARTIAL');
  assert.equal(visibleOnly.objects[0].bounds_space, 'document');
});

test('bounds arguments and legacy target binding are rejected before native work', async (t) => {
  assert.match(validateBatchBoundsOptions({ uuids: Array(101).fill('id') })!, /TARGET_LIMIT/);
  assert.match(validateBatchBoundsOptions({ uuids: ['x'.repeat(129)] })!, /TARGET_LIMIT/);
  assert.match(validateBatchBoundsOptions({ uuids: ['id'], fields: [...dual, 'bounds'] })!, /OPTIONS_UNSUPPORTED/);
  const server = createDesignProductionMcpServer();
  const client = new Client({ name: 'bounds-test', version: '1' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  t.after(async () => { await client.close(); await server.close(); });
  const call = (args: Record<string, unknown>) => client.callTool({ name: 'get_document_structure', arguments: args });
  const result = await call({ fields: dual, uuids: ['a'], limit: 1 });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /DPM_BATCH_BOUNDS_OPTIONS_UNSUPPORTED/);
  const unsupported = await call({ fields: ['bounds'], uuids: ['a'], document_target: { file_path: '/qa/a.ai' } });
  assert.equal(unsupported.isError, true);
  assert.match(JSON.stringify(unsupported.content), /DPM_DOCUMENT_BINDING_UNSUPPORTED/);
});
