import assert from 'node:assert/strict';
import test from 'node:test';
import { lstat, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductAuthorizationRegistry } from '../src/mcp/product-authorization.js';
import { TrackedAdmission } from '../src/mcp/tracked-admission.js';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dpm-p2b-auth-')));
  const masterPath = join(root, 'MASTER.ai');
  await writeFile(masterPath, 'inert authorization fixture');
  return { root, masterPath, workPath: join(root, 'WORK.ai'), stateRoot: join(root, 'state') };
}

test('unauthorized product dispatch is rejected before Journal state or handler side effects', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(11);
    registry.sessionOpened('server-session-a', 'untrusted display name');
    const policy = registry.policy(() => 'server-session-a');
    const stateRoot = join(f.stateRoot, 'global-admission');
    const history = { async check() { return undefined; } };
    const admission = new TrackedAdmission(stateRoot, [], undefined, undefined, history as never);
    let dispatches = 0;
    const outcome = await admission.runWithContract('get_document_info', async () => { dispatches++; return {}; },
      () => true, {}, policy);
    assert.equal(outcome.code, 'PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED');
    assert.equal(dispatches, 0);
    await assert.rejects(lstat(stateRoot), { code: 'ENOENT' });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('out-of-scope business dispatch is rejected with zero handler calls and no Journal lock', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(111);
    registry.sessionOpened('server-session', 'client');
    registry.grant({ generation: 111, sessionId: 'server-session',
      grantId: '99999999-9999-4999-8999-999999999999', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } });
    const policy = registry.policy(() => 'server-session');
    const stateRoot = join(f.stateRoot, 'global-admission');
    const admission = new TrackedAdmission(stateRoot, [], undefined, undefined,
      { async check() { return undefined; } } as never);
    let dispatches = 0;
    const result = await admission.runWithContract('delete_objects', async () => { dispatches++; return {}; },
      () => true, { uuids: ['target'], approved: true }, policy);
    assert.equal(result.code, 'PRODUCT_SCOPE_DENIED');
    assert.equal(dispatches, 0);
    await assert.rejects(lstat(stateRoot), { code: 'ENOENT' });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('Desktop grant is generation and actual SDK session bound; MCP caller scope fields do not grant access', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(12);
    registry.sessionOpened('server-session-a', 'client A');
    registry.sessionOpened('server-session-b', 'client B');
    const scope = { masterPath: f.masterPath, workPath: f.workPath,
      edit: { uuid: 'target-uuid', opacity: 50 } };
    assert.throws(() => registry.grant({ generation: 99, sessionId: 'server-session-a',
      grantId: '11111111-1111-4111-8111-111111111111', revision: 1, scope }), /GENERATION_MISMATCH/);
    registry.grant({ generation: 12, sessionId: 'server-session-a',
      grantId: '11111111-1111-4111-8111-111111111111', revision: 1, scope });
    const selected = registry.policy(() => 'server-session-a');
    const otherSession = registry.policy(() => 'server-session-b');
    assert.equal(selected.authorize('get_document_info', {}), true);
    assert.equal(selected.scopeForReservation()?.masterPath, f.masterPath);
    selected.release?.();
    assert.equal(otherSession.hasActiveGrant?.(), false);
    assert.equal(otherSession.authorize('get_document_info', { approved: true, authorized: true, scope }), false);
    assert.throws(() => registry.grant({ generation: 12, sessionId: 'server-session-b',
      grantId: '22222222-2222-4222-8222-222222222222', revision: 1, scope }), /TASK_ALREADY_ACTIVE/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('one bounded task covers only the existing six exact product routes and permits in-scope batching', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(13);
    registry.sessionOpened('server-session', 'test client');
    registry.grant({ generation: 13, sessionId: 'server-session',
      grantId: '33333333-3333-4333-8333-333333333333', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath, edit: { uuid: 'target-uuid', opacity: 50 },
        pngPath: join(f.root, 'WORK.png'), pdfPath: join(f.root, 'WORK.pdf') } });
    const policy = registry.policy(() => 'server-session');
    assert.equal(policy.authorize('create_work_copy', { masterPath: f.masterPath, workPath: f.workPath }), true);
    const scope = policy.scopeForReservation();
    policy.release?.();
    assert.ok(scope);
    await writeFile(f.workPath, 'inert verified work copy');
    scope.bindVerifiedCopy();
    const exact = [
      ['get_document_info', {}],
      ['modify_object', { uuid: 'target-uuid', coordinate_system: 'document', properties: { opacity: 50 } }],
      ['dpm_save_work_copy', { sessionId: '44444444-4444-4444-8444-444444444444' }],
      ['export', { format: 'png', target: 'artboard:0', output_path: join(f.root, 'WORK.png') }],
      ['export_pdf', { output_path: join(f.root, 'WORK.pdf') }],
    ] as const;
    for (const [tool, input] of exact) {
      assert.equal(policy.authorize(tool, input), true, `${tool} must retain its existing exact grant`);
      policy.release?.();
    }
    assert.equal(policy.authorize('delete_objects', { uuid: 'target-uuid', approved: true }), false);
    assert.equal(policy.authorize('modify_object', { uuid: 'other', coordinate_system: 'document', properties: { opacity: 50 } }), false);
    assert.equal(policy.authorize('export', { format: 'png', target: 'artboard:0', output_path: join(f.root, 'other.png') }), false);
    // Distinct already-approved contracts share one task grant. The current
    // narrow UI budget remains one dispatch per contract.
    assert.equal(policy.hasActiveGrant?.(), true);
    assert.equal(policy.authorize('modify_object', exact[1][1]), false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('replacing the authorized WORK file invalidates the bound document identity', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(131);
    registry.sessionOpened('server-session', 'test client');
    registry.grant({ generation: 131, sessionId: 'server-session',
      grantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath,
        edit: { uuid: 'target-uuid', opacity: 50 } } });
    const policy = registry.policy(() => 'server-session');
    assert.equal(policy.authorize('create_work_copy', { masterPath: f.masterPath, workPath: f.workPath }), true);
    const scope = policy.scopeForReservation();
    policy.release?.();
    assert.ok(scope);
    await writeFile(f.workPath, 'original verified copy');
    scope.bindVerifiedCopy();
    await rename(f.workPath, join(f.root, 'renamed-original.ai'));
    await writeFile(f.workPath, 'replacement copy');
    assert.equal(policy.authorize('modify_object', { uuid: 'target-uuid', coordinate_system: 'document',
      properties: { opacity: 50 } }), false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('revocation blocks new dispatch and acknowledges only after the admitted operation resolves', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(14);
    registry.sessionOpened('server-session', 'test client');
    const grantId = '55555555-5555-4555-8555-555555555555';
    registry.grant({ generation: 14, sessionId: 'server-session', grantId, revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } });
    const policy = registry.policy(() => 'server-session');
    assert.equal(policy.authorize('get_document_info', {}), true);
    let revoked = false;
    const revoke = registry.revoke('server-session', grantId, 1).then(() => { revoked = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(revoked, false);
    assert.equal(policy.isReservationCurrent?.(), false);
    assert.equal(policy.authorize('get_document_info', {}), false);
    policy.release?.();
    await revoke;
    assert.equal(revoked, true);
    assert.equal(policy.hasActiveGrant?.(), false);
    assert.throws(() => registry.grant({ generation: 14, sessionId: 'server-session', grantId,
      revision: 1, scope: { masterPath: f.masterPath, workPath: f.workPath } }), /SESSION_GRANT_ALREADY_USED/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('revocation during locked history recheck prevents the native callback before the durable dispatch gate', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(141);
    registry.sessionOpened('server-session', 'test client');
    const grantId = '77777777-7777-4777-8777-777777777777';
    registry.grant({ generation: 141, sessionId: 'server-session', grantId, revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } });
    const policy = registry.policy(() => 'server-session');
    let checks = 0;
    let signalRecheck!: () => void;
    let releaseRecheck!: () => void;
    const recheckStarted = new Promise<void>(resolve => { signalRecheck = resolve; });
    const recheckGate = new Promise<void>(resolve => { releaseRecheck = resolve; });
    const history = {
      async check() { checks++; if (checks === 2) { signalRecheck(); await recheckGate; } return undefined; },
      trustedInitialRecord(value: { executionId: string; toolName: string; state: string }) {
        return value.executionId === '88888888-8888-4888-8888-888888888888' && value.state === 'not_dispatched';
      },
      async appendExecution() { return 'a'.repeat(64); },
    };
    const admission = new TrackedAdmission(join(f.stateRoot, 'global-admission'), [], undefined, undefined,
      history as never);
    await admission.journal.persist({ documentToken: admission.domain,
      executionId: '88888888-8888-4888-8888-888888888888', toolName: 'product-seed', state: 'not_dispatched' }, 'intent');
    let dispatches = 0;
    const resultPromise = admission.runWithContract('get_document_info', async () => { dispatches++; return {}; },
      () => true, {}, policy);
    await recheckStarted;
    let revokeComplete = false;
    const revokePromise = registry.revoke('server-session', grantId, 1).then(() => { revokeComplete = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(revokeComplete, false);
    releaseRecheck();
    const result = await resultPromise;
    await revokePromise;
    assert.equal(result.code, 'PRODUCT_SCOPE_DENIED');
    assert.equal(dispatches, 0);
    assert.equal(revokeComplete, true);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('disconnect and new Runtime generation discard prior authorization', async () => {
  const f = await fixture();
  try {
    const oldRuntime = new ProductAuthorizationRegistry(15);
    oldRuntime.sessionOpened('server-session', 'test client');
    oldRuntime.grant({ generation: 15, sessionId: 'server-session',
      grantId: '66666666-6666-4666-8666-666666666666', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } });
    oldRuntime.sessionClosed('server-session');
    assert.equal(oldRuntime.policy(() => 'server-session').hasActiveGrant?.(), false);
    const restarted = new ProductAuthorizationRegistry(16);
    assert.equal(restarted.policy(() => 'server-session').hasActiveGrant?.(), false);
    assert.throws(() => restarted.grant({ generation: 15, sessionId: 'server-session',
      grantId: '66666666-6666-4666-8666-666666666666', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } }), /GENERATION_MISMATCH/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('finished task grant is terminal and requires a fresh SDK session for another task', async () => {
  const f = await fixture();
  try {
    const registry = new ProductAuthorizationRegistry(17);
    registry.sessionOpened('finished-session', 'test client');
    registry.grant({ generation: 17, sessionId: 'finished-session',
      grantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } });
    const policy = registry.policy(() => 'finished-session');
    policy.finish?.();
    assert.equal(policy.hasActiveGrant?.(), false);
    assert.throws(() => registry.grant({ generation: 17, sessionId: 'finished-session',
      grantId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', revision: 1,
      scope: { masterPath: f.masterPath, workPath: f.workPath } }), /SESSION_GRANT_ALREADY_USED/);
    registry.sessionOpened('fresh-session', 'same client');
    assert.doesNotThrow(() => registry.grant({ generation: 17, sessionId: 'fresh-session',
      grantId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', revision: 1,
      scope: { masterPath: f.masterPath, workPath: join(f.root, 'WORK-2.ai') } }));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
