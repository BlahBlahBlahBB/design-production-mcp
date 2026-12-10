import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('Product runtime staging retains HTTP and excludes standalone stdio and tests', () => {
  const root = mkdtempSync(join(tmpdir(), 'dpm-product-entrypoint-'));
  try {
    const source = join(root, 'source');
    const destination = join(root, 'product', 'dist');
    mkdirSync(join(source, 'src', 'mcp'), { recursive: true });
    mkdirSync(join(source, 'tests'), { recursive: true });
    writeFileSync(join(source, 'src', 'mcp', 'http.js'), 'export {};');
    writeFileSync(join(source, 'src', 'mcp', 'stdio.js'), 'throw new Error("must not run");');
    writeFileSync(join(source, 'tests', 'fixture.js'), '');
    const helper = resolve(process.cwd(), 'desktop/scripts/stage-product-runtime-dist.mjs');
    const staged = spawnSync(process.execPath, [helper, source, destination], { encoding: 'utf8' });
    assert.equal(staged.status, 0, staged.stderr);
    assert.equal(existsSync(join(destination, 'src', 'mcp', 'http.js')), true);
    assert.equal(existsSync(join(destination, 'src', 'mcp', 'stdio.js')), false);
    assert.equal(existsSync(join(destination, 'tests')), false);
    const direct = spawnSync(process.execPath, [join(destination, 'src', 'mcp', 'stdio.js')], {
      encoding: 'utf8', env: { ...process.env, DPM_RUNTIME_MODE: 'development', DPM_PRODUCT_MODE: 'true' },
    });
    assert.notEqual(direct.status, 0);
    assert.match(direct.stderr, /MODULE_NOT_FOUND|Cannot find module/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
