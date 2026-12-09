import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';
import { observeArtworkSchema } from '../src/illustrator/core/ie3jp/tools/read/observe-artwork.js';

const root = process.cwd();
const source = readFileSync(`${root}/src/illustrator/core/ie3jp/tools/read/observe-artwork.ts`, 'utf8');
const registrySource = readFileSync(`${root}/src/illustrator/core/ie3jp/tools/registry.ts`, 'utf8');

test('observe_artwork is registered exactly once with its backward-compatible optional paging', () => {
  const registered = (createDesignProductionMcpServer() as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  assert.ok(registered.observe_artwork, 'observe_artwork must be registered');
  assert.equal(Object.keys(registered).filter((name) => name === 'observe_artwork').length, 1);
  assert.equal((registrySource.match(/registerObserveArtwork\(server\)/g) ?? []).length, 1);
  assert.equal(observeArtworkSchema.safeParse({}).success, true);
  assert.equal(observeArtworkSchema.safeParse({ artboard_index: 0 }).success, true);
  assert.equal(observeArtworkSchema.safeParse({ artboard_index: -1 }).success, false);
  assert.equal(observeArtworkSchema.safeParse({ limit: 3, scan_limit: 5, cursor: "token" }).success, true);
  assert.equal(observeArtworkSchema.safeParse({ limit: 0 }).success, false);
  assert.equal(observeArtworkSchema.safeParse({ artboard_index: 0.5 }).success, false);
  assert.equal(observeArtworkSchema.safeParse({ artboard_index: 0, include_descendants: true }).success, false);
});

test('observe_artwork reads the active artboard by default and accepts an explicit index without activation', () => {
  assert.match(source, /doc\.artboards\.getActiveArtboardIndex\(\)/);
  assert.match(source, /params\.artboard_index !== undefined/);
  assert.match(source, /INVALID_ARTBOARD_INDEX/);
  assert.doesNotMatch(source, /setActiveArtboardIndex/);
});

test('observe_artwork uses only direct artwork roots and the read identity helper', () => {
  assert.match(source, /walkLayers\(layer,path,layerDepth\+1,lineage,at\)/);
  assert.match(source, /if \(item\.parent !== layer\) return null/);
  assert.match(source, /readItemIdentity\(item\)/);
  assert.doesNotMatch(source, /item\.pageItems|ensureUUID|setNoteMeta|_writeLegacyNoteUUID/);
  assert.doesNotMatch(source, /\.note\s*=/);
});

test('observe_artwork has no Illustrator state-changing setters', () => {
  assert.doesNotMatch(source, /doc\.selection\s*=(?!=)/);
  assert.doesNotMatch(source, /item\.selected\s*=(?!=)/);
  assert.doesNotMatch(source, /doc\.activeLayer\s*=(?!=)/);
  assert.doesNotMatch(source, /app\.coordinateSystem\s*=(?!=)/);
  assert.doesNotMatch(source, /\.save\s*\(/);
  assert.match(source, /executeToolJsx\(observeArtworkJsx, params, \{ activate: false \}\)/);
});
