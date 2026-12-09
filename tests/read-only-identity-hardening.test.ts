import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
const coordinator = readFileSync('src/executor/execution-coordinator.ts', 'utf8');

const common = readFileSync(new URL('../src/illustrator/core/ie3jp/jsx/helpers/common.jsx', import.meta.url), 'utf8');
const readers = [
  'check-contrast', 'get-colors', 'get-effects', 'get-groups', 'get-images',
  'get-layers', 'get-overprint-info', 'get-path-items', 'get-selection', 'get-symbols',
];
const legacy = '11111111-2222-4333-8444-555555555555';

test('all ten audited read entrypoints use the non-writing identity helper', () => {
  for (const tool of readers) {
    const source = readFileSync(`src/illustrator/core/ie3jp/tools/read/${tool}.ts`, 'utf8');
    assert.match(source, /readItemIdentity\(/, tool);
    assert.doesNotMatch(source, /ensureUUID\(/, tool);
  }
});

test('readItemIdentity prefers native ids and only reads legacy notes without writing', () => {
  let noteWrites = 0;
  const item = { uuid: 'native-1', get note() { return legacy; }, set note(_) { noteWrites++; } };
  const result = runInNewContext(common + '\nJSON.stringify(readItemIdentity(item))', { item });
  assert.deepEqual(JSON.parse(result), { uuid: 'native-1', identity_status: 'NATIVE' });
  assert.equal(noteWrites, 0);
  const old = { get uuid() { throw Error('not available'); }, note: legacy };
  const oldResult = runInNewContext(common + '\nJSON.stringify(readItemIdentity(item))', { item: old });
  assert.deepEqual(JSON.parse(oldResult), { uuid: legacy, identity_status: 'LEGACY' });
  const missing = { get uuid() { return null; }, note: '' };
  const missingResult = runInNewContext(common + '\nJSON.stringify(readItemIdentity(item))', { item: missing });
  assert.deepEqual(JSON.parse(missingResult), { uuid: null, identity_status: 'UNAVAILABLE' });
});

test('the UNKNOWN read allowlist is limited to the ten audited tools', () => {
  for (const name of readers) assert.match(coordinator, new RegExp(`"${name.replaceAll('-', '_')}"`), name);
  for (const name of ['capture_preview', 'create_rectangle', 'switch_document']) {
    assert.doesNotMatch(coordinator, new RegExp(`"${name}"`), name);
  }
  assert.match(coordinator, /tool === "find_objects" && isRecord\(input\) && input\.set_properties === undefined/);
});
