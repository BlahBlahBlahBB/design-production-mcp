import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';
import { cleanupTmpDirSync, ensureTmpDir } from '../src/illustrator/core/ie3jp/executor/file-transport.js';
import type { JsxResult } from '../src/illustrator/core/ie3jp/executor/jsx-runner.js';
import { createSmartTextAutoFlowIllustratorAdapter } from '../src/illustrator/core/smart-text-auto-flow/illustrator-adapter.js';
import { discoverAutoFlow } from '../src/illustrator/core/smart-text-auto-flow/discovery.js';
import { executeSmartTextMutation } from '../src/illustrator/core/smart-text-auto-flow/transaction.js';
import { mutationsForModifyOperations } from '../src/illustrator/core/smart-text-auto-flow/mutation-descriptors.js';

type Rect = [number, number, number, number];
type Node = { typename: string; parent?: Node; pageItems?: Item[]; hidden?: boolean; locked?: boolean };
type Item = Node & {
  uuid: string;
  geometricBounds: Rect;
  translate(x: number, y: number): void;
  translates: number[];
};
const TextType = { POINTTEXT: 1, AREATEXT: 2 };
const old = 'old';
const long = 'x'.repeat(60);

function path(uuid: string, bounds: Rect, flags: Partial<Node> = {}) {
  const pathPoints = [[bounds?.[0], bounds?.[1]], [bounds?.[2], bounds?.[3]]].map((anchor) => ({
    anchor, leftDirection: [...anchor], rightDirection: [...anchor], pointType: 'corner',
  }));
  return {
    uuid, typename: 'PathItem', geometricBounds: bounds, translates: [] as number[], closed: false, pathPoints,
    stroked: true, strokeWidth: 2, ...flags,
    translate(_x: number, y: number) {
      this.translates.push(y);
      this.geometricBounds = [bounds[0], this.geometricBounds[1] + y, bounds[2], this.geometricBounds[3] + y];
      for (const point of this.pathPoints) {
        for (const xy of [point.anchor, point.leftDirection, point.rightDirection]) xy[1] += y;
      }
    },
  };
}

function frame(uuid: string, kind = TextType.POINTTEXT, top = 100, left = 0, contents = old) {
  const textPath = { top, left, width: 100, height: 20 };
  const style = { size: 12, leading: 14, autoLeading: false, tracking: 0 };
  let text = contents;
  let failWrite = false;
  let reflowWidth = false;
  const result = {
    uuid, typename: 'TextFrame', kind, textPath, translates: [] as number[], writes: [] as string[], paragraphs: [],
    story: { textFrames: [uuid] },
    get contents() { return text; },
    set contents(value: string) {
      if (failWrite && value === long) throw new Error('fixture write failure');
      this.writes.push(value);
      text = value;
    },
    get characters() { return [...text].map(() => ({ characterAttributes: { ...style } })); },
    get textRange() { return { contents: text, end: text.length }; },
    get lines() {
      const required = text.length > 20 ? 60 : 20;
      return [{ end: textPath.height + 0.000001 >= required ? text.length : 0 }];
    },
    get geometricBounds(): Rect {
      const width = kind === TextType.POINTTEXT && reflowWidth ? text.length * 5 : textPath.width;
      return [textPath.left, textPath.top, textPath.left + width, textPath.top - textPath.height];
    },
    translate(_x: number, y: number) { this.translates.push(y); textPath.top += y; },
    failOnLongWrite() { failWrite = true; },
    enableWidthReflow() { reflowWidth = true; },
  };
  return result;
}

function group(uuid: string, pageItems: Item[]) {
  const result = {
    uuid, typename: 'GroupItem', pageItems, translates: [] as number[],
    get geometricBounds(): Rect {
      const bounds = pageItems.map((item) => item.geometricBounds);
      return [Math.min(...bounds.map((b) => b[0])), Math.max(...bounds.map((b) => b[1])),
        Math.max(...bounds.map((b) => b[2])), Math.min(...bounds.map((b) => b[3]))];
    },
    translate(x: number, y: number) {
      this.translates.push(y);
      for (const child of pageItems) child.translate(x, y);
    },
  };
  for (const child of pageItems) child.parent = result;
  return result;
}

// Uses the same mocked ExtendScript globals as the diagnostic VM harness.
function harness(items: Item[]) {
  const byUuid = new Map<string, Item>();
  let layerTraversal = false;
  let scans = 0;
  const doc = {
    typename: 'Document', selection: [],
    get layers() { layerTraversal = true; return [layer]; },
    artboards: [{ artboardRect: [-1000, 1000, 1000, -10000] }],
    getPageItemFromUuid: (uuid: string) => byUuid.get(uuid),
  };
  const layer: Node = { typename: 'Layer', pageItems: items, parent: doc };
  function index(item: Item) {
    byUuid.set(item.uuid, item);
    item.pageItems?.forEach(index);
  }
  for (const item of items) {
    item.parent = layer;
    index(item);
  }
  const operations: string[] = [];
  function evaluate(code: string, params: Record<string, unknown>, helpers?: string): JsxResult {
    operations.push(String(params.operation ?? 'mutation'));
    layerTraversal = false;
    let result: JsxResult | undefined;
    const script = helpers ? `${helpers}
preflightChecks = fixturePreflight;
readParamsFile = fixtureReadParams;
writeResultFile = fixtureWriteResult;
${code}` : code;
    const writeResult = (_path: string, value: JsxResult) => { result = structuredClone(value); };
    runInNewContext(script, {
      preflightChecks: () => null, readParamsFile: () => params,
      fixturePreflight: () => null, fixtureReadParams: () => params, fixtureWriteResult: writeResult,
      RESULT_PATH: 'result', PARAMS_PATH: 'params',
      app: { activeDocument: doc, redraw() {} }, TextType, NoColor: class {},
      getArtboardIndexForItem: () => 0, getActiveArtboardRect: () => [0, 1000, 1000, 0],
      _getNativeUUID: (item: Item) => item.uuid, colorToObject: () => ({ type: 'none' }),
      findItemByUUID: (uuid: string) => byUuid.get(uuid),
      dpmReadBounds: (item: Item) => {
        const [left, top, right, bottom] = item.geometricBounds;
        return { left, top, right, bottom, width: right - left, height: top - bottom };
      },
      writeResultFile: writeResult,
    });
    if (layerTraversal) scans += 1;
    assert.ok(result, 'JSX must write a result');
    return result;
  }
  const adapter = createSmartTextAutoFlowIllustratorAdapter(async (code, params) => {
    const result = evaluate(code, params as Record<string, unknown>);
    if (result.error) throw new Error(result.message);
    return result;
  });
  return { adapter, evaluate, operations, documentScans: () => scans };
}

const hLine = () => path('horizontal', [200, 90, 300, 90]);
const vLine = () => path('vertical', [200, 70, 200, 50]);
const point = () => path('single-point', [200, 60, 200, 60]);
const invalidBounds = [
  [100, 100, 0, 0], [0, 0, 100, 100], [0, 100, NaN, 0], [0, 100, Infinity, 0],
  [0, 100, undefined, 0], undefined, [-Number.MAX_VALUE, 100, Number.MAX_VALUE, 0],
] as Rect[];
const artboard = { kind: 'ARTBOARD', artboardIndex: 0 } as const;

function state(item: ReturnType<typeof path>) {
  return structuredClone({ bounds: item.geometricBounds, points: item.pathPoints, closed: item.closed,
    hidden: item.hidden, locked: item.locked, stroked: item.stroked, strokeWidth: item.strokeWidth });
}

function transaction(run: ReturnType<typeof harness>, targets: ReturnType<typeof frame>[], content = long, failed = false) {
  let callbacks = 0;
  const outcome = executeSmartTextMutation({
    adapter: run.adapter,
    mutations: mutationsForModifyOperations(targets.map((target) => ({ uuid: target.uuid, properties: { contents: content } }))),
    async executeMutation() {
      callbacks += 1;
      for (const target of targets) {
        try { target.contents = content; } catch (error) {
          if (!failed) throw error;
          return { success: false, reason: String(error) };
        }
      }
      return { success: true, reason: '' };
    },
    mutationSucceeded: (result) => result.success,
    failure: (reason) => ({ success: false, reason }),
  });
  return { outcome, callbacks: () => callbacks };
}

test('T01/T02/C01/C02 PointText writes with independent horizontal and vertical paths', async () => {
  for (const line of [hLine(), vLine()]) {
    const text = frame('text');
    const before = state(line);
    const run = transaction(harness([text, line]), [text]);
    const outcome = await run.outcome;
    assert.equal(run.callbacks(), 1, outcome.reason);
    assert.equal(outcome.result.success, true, outcome.reason);
    assert.equal(text.contents, long);
    assert.deepEqual(state(line), before);
  }
});

test('T03/C03/C04/C05 AreaText completes smart growth with unrelated paths', async () => {
  for (const line of [hLine(), vLine(), point()]) {
    const text = frame('text', TextType.AREATEXT);
    const before = state(line);
    const run = transaction(harness([text, line]), [text]);
    const outcome = await run.outcome;
    assert.equal(run.callbacks(), 1, outcome.reason);
    assert.equal(outcome.status, 'SUCCESS', outcome.reason);
    assert.ok(text.textPath.height >= 60 - 0.000001);
    assert.equal(text.contents, long);
    assert.deepEqual(state(line), before);
  }
});

test('T04/C12 refuses true growth and swept collisions and restores the mutation', async () => {
  for (const [line, downstream] of [
    [path('growth-line', [5, 65, 95, 65]), undefined],
    [path('sweep-line', [5, 30, 95, 30]), path('mover', [0, 55, 100, 45])],
  ] as const) {
    const text = frame('text', TextType.AREATEXT);
    const before = state(line);
    const fixture = harness(downstream ? [text, line, downstream] : [text, line]);
    const run = transaction(fixture, [text]);
    const outcome = await run.outcome;
    assert.equal(run.callbacks(), 1, outcome.reason);
    assert.equal(outcome.rolledBack, true, outcome.reason);
    assert.equal(outcome.status, 'APPLY_FAILED_ROLLED_BACK', outcome.reason);
    assert.match(outcome.reason ?? '', /collision.*line/i);
    assert.equal(text.contents, old);
    assert.equal(text.textPath.height, 20);
    assert.deepEqual(state(line), before);
    assert.ok(fixture.operations.includes('verify_restore'));
    assert.ok(!downstream?.translates.some((dy) => dy !== 0));
  }
});

test('T05/C06 grouped degenerate path follows only its deduplicated move owner', async () => {
  const text = frame('text', TextType.AREATEXT);
  const child = path('child-line', [5, 50, 95, 50]);
  const original = state(child);
  const fixed = path('fixed-child', [0, 55, 100, 35]);
  const owner = group('owner', [child, fixed]);
  const run = transaction(harness([text, owner]), [text]);
  const outcome = await run.outcome;
  assert.equal(run.callbacks(), 1, outcome.reason);
  assert.equal(outcome.status, 'SUCCESS', outcome.reason);
  assert.equal(outcome.appliedMoveCount, 1);
  assert.equal(owner.translates.length, 1);
  assert.deepEqual(child.translates, owner.translates);
  assert.equal(owner.geometricBounds[1] - child.geometricBounds[1], 5);
  assert.equal(child.geometricBounds[3], child.geometricBounds[1]);
  assert.deepEqual(child.pathPoints, original.points.map((p) => ({
    pointType: p.pointType,
    anchor: [p.anchor[0], p.anchor[1] + owner.translates[0]],
    leftDirection: [p.leftDirection[0], p.leftDirection[1] + owner.translates[0]],
    rightDirection: [p.rightDirection[0], p.rightDirection[1] + owner.translates[0]],
  })));
  assert.equal(child.closed, original.closed);
  assert.equal(child.parent?.typename, 'GroupItem');
});

test('C06/C09 restores an already moved group when a later owner translation fails', async () => {
  const text = frame('text', TextType.AREATEXT);
  const child = path('child-line', [5, 50, 95, 50]);
  const owner = group('owner', [child, path('fixed-child', [0, 55, 100, 35])]);
  const next = path('next', [0, 25, 100, 5]);
  next.translate = () => { throw new Error('fixture later owner translation failed'); };
  const initialPath = state(child);
  const initialOwner = owner.geometricBounds;
  const fixture = harness([text, owner, next, hLine()]);
  const run = transaction(fixture, [text]);
  const outcome = await run.outcome;
  assert.equal(run.callbacks(), 1, outcome.reason);
  assert.equal(outcome.status, 'APPLY_FAILED_ROLLED_BACK', outcome.reason);
  assert.equal(outcome.appliedMoveCount, 1);
  assert.equal(owner.translates.length, 2);
  assert.deepEqual(child.translates, owner.translates);
  assert.deepEqual(owner.geometricBounds, initialOwner);
  assert.deepEqual(state(child), initialPath);
  assert.equal(text.contents, old);
  assert.ok(fixture.operations.includes('verify_restore'));
});

test('C11/C12 rejects PointText growth into a line and permits unchanged existing overlap', async () => {
  const text = frame('text');
  text.enableWidthReflow();
  const line = path('point-text-obstacle', [60, 95, 60, 85]);
  const overlapping = path('existing-overlap', [5, 95, 10, 95]);
  const before = [state(line), state(overlapping)];
  const fixture = harness([text, line, overlapping]);
  const sameWidth = transaction(fixture, [text], 'new');
  assert.equal((await sameWidth.outcome).result.success, true);
  assert.equal(sameWidth.callbacks(), 1);
  const growth = transaction(fixture, [text]);
  const outcome = await growth.outcome;
  assert.equal(growth.callbacks(), 1);
  assert.equal(outcome.status, 'APPLY_FAILED_ROLLED_BACK', outcome.reason);
  assert.match(outcome.reason ?? '', /potential collision with protected path point-text-obstacle/);
  assert.equal(text.contents, 'new');
  assert.deepEqual([state(line), state(overlapping)], before);
});

test('T06/C08 positive-size PathItem still participates in layout', async () => {
  const text = frame('text', TextType.AREATEXT);
  const rectangle = path('rect', [0, 55, 100, 35]);
  const fixture = harness([text, rectangle, hLine()]);
  const run = transaction(fixture, [text]);
  const outcome = await run.outcome;
  assert.equal(run.callbacks(), 1, outcome.reason);
  assert.equal(outcome.status, 'SUCCESS', outcome.reason);
  assert.equal(outcome.appliedMoveCount, 1);
  assert.equal(rectangle.translates.length, 1);
  assert.ok(rectangle.translates[0] < -39);
});

test('T07/C10 invalid coordinates or overflowing extent are rejected before mutation', async () => {
  for (const bounds of invalidBounds) {
    const text = frame('text', TextType.AREATEXT);
    const run = transaction(harness([text, path('invalid', bounds)]), [text]);
    const outcome = await run.outcome;
    assert.equal(outcome.status, 'PRECHECK_FAILED');
    assert.equal(run.callbacks(), 0);
    assert.equal(text.contents, old);
  }
});

test('T08/C09/C11 partial writes restore AreaText and PointText, preserve non-targets, and verify', async () => {
  for (const firstKind of [TextType.AREATEXT, TextType.POINTTEXT]) {
    const first = frame('first', firstKind);
    const second = frame('second', TextType.AREATEXT, 55);
    second.failOnLongWrite();
    const line = hLine();
    const unrelated = frame('unrelated', TextType.POINTTEXT, 80, 200);
    const before = state(line);
    const fixture = harness([first, second, line, unrelated]);
    const run = transaction(fixture, [first, second], long, true);
    const outcome = await run.outcome;
    assert.equal(run.callbacks(), 1, outcome.reason);
    assert.equal(outcome.status, 'MUTATION_FAILED_ROLLED_BACK', outcome.reason);
    assert.equal(first.contents, old);
    assert.equal(second.contents, old);
    assert.equal(unrelated.contents, old);
    assert.deepEqual(state(line), before);
    assert.ok(fixture.operations.includes('verify_restore'));
  }
});

test('B01–B12 actual Adapter snapshot and Discovery preserve raw geometry', async (t) => {
  const snapshotCases: Array<[string, Item[], string[], Rect?]> = [
    ['B01 normal rectangle', [frame('text'), path('path', [0, 100, 100, 0])], ['text'], [0, 100, 100, 0]],
    ['B02 horizontal', [frame('text'), path('path', [0, 100, 100, 100])], ['text'], [0, 100, 100, 100]],
    ['B03 vertical', [frame('text'), path('path', [0, 100, 0, 0])], ['text'], [0, 100, 0, 0]],
    ['B04 point', [frame('text'), path('path', [0, 100, 0, 100])], ['text'], [0, 100, 0, 100]],
    ['B07 normal PointText', [frame('text')], ['text']],
    ['B08 normal AreaText', [frame('text', TextType.AREATEXT)], ['text']],
    ['B09 target and unrelated horizontal', [frame('text'), hLine()], ['text'], hLine().geometricBounds],
    ['B10 target and unrelated vertical', [frame('text'), vLine()], ['text'], vLine().geometricBounds],
    ['B11 target and locked hidden path', [frame('text'), path('hidden', [0, 30, 100, 30], { locked: true, hidden: true })], ['text'], [0, 30, 100, 30]],
    ['B12 multiple targets and point', [frame('text'), frame('text2'), point()], ['text', 'text2'], point().geometricBounds],
  ];
  for (const [name, items, ids, expected] of snapshotCases) {
    await t.test(name, async () => {
      const snapshot = await harness(items).adapter.snapshotMutation(ids);
      assert.deepEqual(snapshot.textStates.map((entry) => entry.uuid), ids);
      assert.equal(snapshot.items.length, items.length);
      if (!expected) return;
      const item = snapshot.items.find((entry) => entry.type === 'PATH');
      assert.ok(item);
      const { left, top, right, bottom, width, height } = item.bounds;
      assert.deepEqual([left, top, right, bottom], expected);
      assert.deepEqual([width, height], [right - left, top - bottom]);
      if (item.uuid === 'hidden') assert.ok(item.hidden && item.locked);
      const [source] = (await harness([frame('source', TextType.AREATEXT)]).adapter.snapshotMutation(['source'])).items;
      const found = discoverAutoFlow({ context: artboard, items: [source, item],
        mutations: mutationsForModifyOperations([{ uuid: 'source', properties: { contents: long } }]) });
      assert.notEqual(found.status, 'AUTO_FLOW_UNSUPPORTED_HIERARCHY', found.reason);
      if (width === 0 || height === 0) assert.equal(found.status, 'AUTO_FLOW_NO_DOWNSTREAM_BLOCKS');
    });
  }
  await t.test('B05 reversed bounds', async () => {
    for (const bounds of invalidBounds.slice(0, 2)) {
      await assert.rejects(harness([frame('text'), path('invalid', bounds)]).adapter.snapshotMutation(['text']), /bounds/);
    }
  });
  await t.test('B06 nonfinite, missing and overflow bounds', async () => {
    for (const bounds of invalidBounds.slice(2)) {
      await assert.rejects(harness([frame('text'), path('invalid', bounds)]).adapter.snapshotMutation(['text']));
    }
  });
});

test('C07/C13 locked or hidden paths and empty text semantics', async () => {
  const line = path('line', [0, 95, 100, 95], { locked: true, hidden: true });
  const before = state(line);
  const text = frame('text', TextType.AREATEXT, 100, 0, '');
  const run = transaction(harness([text, line, point()]), [text], 'short');
  assert.equal((await run.outcome).status, 'SUCCESS_NO_GROWTH');
  assert.equal(run.callbacks(), 1);
  assert.deepEqual(state(line), before);
  const emptyPoint = frame('empty-point', TextType.POINTTEXT, 100, 0, '');
  emptyPoint.enableWidthReflow();
  const empty = transaction(harness([emptyPoint, point()]), [emptyPoint], 'short');
  assert.equal((await empty.outcome).status, 'PRECHECK_FAILED');
  assert.equal(empty.callbacks(), 0);
});

test('SIMULATED real modify_objects handler and batch JSX at 1, 10, 50 and 145 targets', async (t) => {
  // Intercept the OS process boundary before any request. The real runner
  // still writes/reads its isolated transport files and runs the tool paths.
  const originalExec = childProcess.execFile;
  const transport = process.env.ILLUSTRATOR_MCP_TRANSPORT;
  process.env.ILLUSTRATOR_MCP_TRANSPORT = 'osascript';
  let fixture: ReturnType<typeof harness>;
  let bridgeCalls = 0;
  childProcess.execFile = ((command: string, args: string[], _options: unknown, callback: (err: Error | null, stdout: string, stderr: string) => void) => {
    assert.equal(command, 'osascript');
    bridgeCalls += 1;
    const runner = readFileSync(args[0], 'utf8');
    const scriptPath = runner.match(/do javascript of file "([^"]+)"/)?.[1];
    assert.ok(scriptPath);
    const jsx = readFileSync(scriptPath, 'utf8');
    const envelope = jsx.match(/^var PARAMS_PATH = (.+);\nvar RESULT_PATH = (.+);\n/m);
    assert.ok(envelope);
    const params = JSON.parse(readFileSync(JSON.parse(envelope[1]), 'utf8'));
    const code = jsx.slice((envelope.index ?? 0) + envelope[0].length).replace(/\}\)\(\);\s*$/, '');
    const helpers = jsx.slice(0, envelope.index).replace(/^\uFEFF?\(function\(\) \{\n/, '');
    const output = fixture.evaluate(code, params, helpers);
    writeFileSync(JSON.parse(envelope[2]), JSON.stringify(output));
    queueMicrotask(() => callback(null, '', ''));
    return { kill() {} };
  }) as typeof childProcess.execFile;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = originalExec;
    syncBuiltinESMExports();
    if (transport === undefined) delete process.env.ILLUSTRATOR_MCP_TRANSPORT;
    else process.env.ILLUSTRATOR_MCP_TRANSPORT = transport;
    cleanupTmpDirSync();
  });
  await ensureTmpDir();
  const server = createDesignProductionMcpServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'degenerate-path-test', version: '1' });
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(st);
  await client.connect(ct);

  for (const count of [1, 10, 50, 145]) {
    await t.test(`BATCH_${count}`, async () => {
      const targets = Array.from({ length: count }, (_, index) => frame(`text-${index}`, TextType.POINTTEXT, 100 - index * 25));
      const lines = [hLine(), vLine()];
      const nonTarget = frame('non-target', TextType.AREATEXT, 100, 250);
      const original = lines.map(state);
      const nonTargetBefore = { ...nonTarget.textPath, contents: nonTarget.contents };
      fixture = harness([...targets, ...lines, nonTarget]);
      bridgeCalls = 0;
      const operations = targets.map((item, index) => ({ uuid: item.uuid, properties: { contents: `unique ${index} / ${count}` } }));
      const response = await client.callTool({ name: 'modify_objects', arguments: { operations, coordinate_system: 'document' } });
      const payload = JSON.parse((response.content as Array<{ text: string }>)[0].text);
      const accuracy = targets.filter((item, index) => item.contents === operations[index].properties.contents).length;
      const nonTargetChanges = lines.filter((line, index) => JSON.stringify(state(line)) !== JSON.stringify(original[index])).length +
        Number(JSON.stringify({ ...nonTarget.textPath, contents: nonTarget.contents }) !== JSON.stringify(nonTargetBefore));
      const stats = { MCP_CALL_COUNT: 1, BRIDGE_CALL_COUNT: bridgeCalls, DOCUMENT_SCAN_COUNT: fixture.documentScans(),
        SNAPSHOT_COUNT: fixture.operations.filter((operation) => operation === 'snapshot').length,
        MUTATION_CALLBACK_COUNT: fixture.operations.filter((operation) => operation === 'mutation').length,
        CONTENT_ACCURACY: `${accuracy}/${count}`, NON_TARGET_CHANGES: nonTargetChanges,
        ROLLBACK_STATUS: fixture.operations.includes('verify_restore') ? 'verified' : 'not needed' };
      t.diagnostic(JSON.stringify(stats));
      assert.equal(payload.success, true, payload.message);
      assert.equal(payload.success_count, count);
      assert.equal(stats.DOCUMENT_SCAN_COUNT, 1);
      assert.equal(stats.SNAPSHOT_COUNT, 1);
      assert.equal(stats.MUTATION_CALLBACK_COUNT, 1);
      assert.equal(accuracy, count);
      assert.equal(nonTargetChanges, 0);
      assert.equal(stats.ROLLBACK_STATUS, 'not needed');
    });
  }
  await t.test('T08/C09 handler verifies restoration after a partial batch failure', async () => {
    const first = frame('first');
    const second = frame('second');
    const line = hLine();
    const before = state(line);
    second.failOnLongWrite();
    fixture = harness([first, second, line, vLine()]);
    bridgeCalls = 0;
    const operations = [first, second].map((item) => ({ uuid: item.uuid, properties: { contents: long } }));
    const response = await client.callTool({ name: 'modify_objects', arguments: { operations, coordinate_system: 'document' } });
    const payload = JSON.parse((response.content as Array<{ text: string }>)[0].text);
    assert.equal(payload.success, false);
    assert.match(payload.message, /MUTATION_FAILED_ROLLED_BACK/);
    assert.equal(fixture.operations.filter((operation) => operation === 'mutation').length, 1);
    assert.deepEqual(fixture.operations, ['snapshot', 'mutation', 'restore', 'verify_restore', 'read_protection_items']);
    assert.deepEqual([first.contents, second.contents], [old, old]);
    assert.deepEqual(first.writes, [long, old]);
    assert.deepEqual(second.writes, [old]);
    assert.deepEqual(state(line), before);
    t.diagnostic(JSON.stringify({ BRIDGE_CALL_COUNT: bridgeCalls, ROLLBACK_STATUS: 'verified' }));
  });
});
