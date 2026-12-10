import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoreWriteJournal, CoreWriteJournalError } from '../src/production/core-write/journal.js';

test('immutable journal append is exclusive, durable-shaped, and preserves earlier bytes under races', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dpm-ledger-'));
  const journal = new CoreWriteJournal(join(root, 'global'));
  const token = journal.tokenFor('synthetic-domain');
  try {
    const lock = await journal.acquire(token, 'execution-lock');
    try {
      const recordDir = join(root, 'executions');
      await journal.appendImmutable(recordDir, 'first.confirmed_success.json', '{"state":"confirmed_success"}\n');
      const original = await readFile(join(recordDir, 'first.confirmed_success.json'));
      const raced = await Promise.allSettled([
        journal.appendImmutable(recordDir, 'second.confirmed_success.json', '{"executionId":"second"}\n'),
        journal.appendImmutable(recordDir, 'second.confirmed_success.json', '{"executionId":"attacker"}\n'),
      ]);
      assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(raced.filter(r => r.status === 'rejected').length, 1);
      assert.deepEqual(await readFile(join(recordDir, 'first.confirmed_success.json')), original);
      const names = await readdir(recordDir);
      assert.equal(names.filter(n => n === 'second.confirmed_success.json').length, 1);
      assert.ok(names.every(n => !n.endsWith('.pending')));
      await assert.rejects(journal.appendImmutable(recordDir, 'first.confirmed_success.json', 'replacement'),
        e => e instanceof CoreWriteJournalError && e.code === 'CORE_WRITE_JOURNAL_APPEND_EXISTS');
      assert.deepEqual(await readFile(join(recordDir, 'first.confirmed_success.json')), original);
    } finally { await lock.release(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('same-domain admission lock rejects a concurrent execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dpm-ledger-lock-'));
  const journal = new CoreWriteJournal(root);
  const token = journal.tokenFor('same-domain');
  try {
    const first = await journal.acquire(token, 'first');
    await assert.rejects(journal.acquire(token, 'second'),
      e => e instanceof CoreWriteJournalError && e.code === 'CORE_WRITE_GUARD_LOCK_HELD');
    await first.release();
    const next = await journal.acquire(token, 'second');
    await next.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('interrupted append after file fsync leaves durable pending evidence instead of a success record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dpm-ledger-crash-'));
  const directory = join(root, 'executions');
  const interrupted = new CoreWriteJournal(join(root, 'journal'), { fault: phase => {
    if (phase === 'append-file-sync') throw new Error('simulated crash after file fsync');
  }});
  try {
    await assert.rejects(interrupted.appendImmutable(directory, 'execution.confirmed_success.json', '{"state":"confirmed_success"}\n'));
    const names = await readdir(directory);
    assert.equal(names.some(n => n === 'execution.confirmed_success.json'), false);
    assert.equal(names.filter(n => n.endsWith('.pending')).length, 1);
    // A fresh reader sees an unresolved artifact and must refuse to interpret
    // the request as completed; no cleanup or success reinterpretation occurs.
    const fresh = await readdir(directory);
    assert.deepEqual(fresh, names);
  } finally { await rm(root, { recursive: true, force: true }); }
});
