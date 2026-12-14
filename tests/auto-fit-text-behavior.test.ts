import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { EXPLICIT_BOUNDS_JSX } from '../src/illustrator/core/ie3jp/tools/geometry.js';

// Historical regression of the pre-integration restoration mechanism. The
// production isolation tests exercise the replacement through its actual JSX.
const source = readFileSync('research/phase-r7-a/smart-text-final-20261214/original-restore-source.ts.saved', 'utf8');
const begin = source.indexOf('const jsxCode = ') + 'const jsxCode = '.length;
const literal = source.slice(begin, source.indexOf('\n`;', begin) + 2);
const jsx = runInNewContext(`(${literal})`, { EXPLICIT_BOUNDS_JSX }) as string;

interface FixtureOptions {
  refuseRestore?: boolean;
  manualLeading?: boolean;
  originalOverset?: boolean;
  styleDefaultBlocksSetter?: boolean;
  invalidateRangesOnStyleRemoval?: boolean;
  invalidateCharacterStyleQueries?: boolean;
  invalidateOriginalWholeRange?: boolean;
  documentDefinitionAttributesInvalid?: boolean;
  appliedStyleAttributesInvalid?: boolean;
  corruptSharedDefaultOnRemoval?: boolean;
  lookupMode?: 'missing' | 'foreign' | 'wrong_style';
}

function fixture(options: FixtureOptions = {}) {
  const contents = 'R7A rollback verification. Original text, size and frame must remain unchanged after a deliberate no-fit range.';
  let size = 12;
  const writes: number[] = [];
  const font = { name: 'InstalledFixtureFont' };
  const leading = options.manualLeading ? 19 : 14.4;
  const temporaryStyles: string[] = [];
  const styleObjects = new Map<string, any>();
  let collectionVersion = 0;
  let documentDefinitionReadsAfterRemoval = 0;
  const mutations: string[] = [], lookups: Array<{ originalDocument: boolean; uuid: string; strict: boolean }> = [];
  const originalStyle = {
    name: 'OriginalFixtureStyle', characterAttributes: { size: 12 },
    applyTo(item: any, clearing: boolean) {
      assert.equal(clearing, false);
      if (item._fullFrameRange) {
        mutations.push('restore_style_range');
        for (const ch of frame.characters) ch.styleRef = originalStyle;
      } else { mutations.push('restore_style_character'); item.styleRef = originalStyle; }
    },
  };
  const doc = {
    typename: 'Document',
    characterStyles: {
      get length() { return 1 + temporaryStyles.length; },
      getByName(name: string) {
        if (name === originalStyle.name) return Object.create(originalStyle, { characterAttributes: { get() {
          if (collectionVersion > 0) {
            documentDefinitionReadsAfterRemoval++;
            if (options.documentDefinitionAttributesInvalid) throw new Error('the value would result in an illegal text range');
          }
          return originalStyle.characterAttributes;
        } } });
        const style = styleObjects.get(name);
        if (!style) throw new Error('Style not found in original document');
        return style;
      },
      add(name: string) {
        mutations.push('add_private_style');
        temporaryStyles.push(name);
        const style = {
          name, characterAttributes: { size: 12 },
          applyTo(item: any, clearing: boolean) {
            assert.equal(clearing, false);
            if (options.refuseRestore) throw new Error('Fixture rejects native restoration');
            // Applying a style without clearing preserves the current local
            // size override. Its default changes only the setter comparison.
            mutations.push('apply_private_style');
            if (item._fullFrameRange) for (const ch of frame.characters) ch.styleRef = style;
            else item.styleRef = style;
          },
          remove() {
            mutations.push('remove_private_style'); temporaryStyles.splice(temporaryStyles.indexOf(name), 1); styleObjects.delete(name); collectionVersion++;
            if (options.corruptSharedDefaultOnRemoval) originalStyle.characterAttributes.size = 99;
          },
        };
        styleObjects.set(name, style);
        return style;
      },
    },
  };
  function appliedView(style: typeof originalStyle) {
    return Object.create(style, { characterAttributes: { get() {
      if (collectionVersion > 0 && options.appliedStyleAttributesInvalid) throw new Error('Applied style attributes are unavailable');
      return style.characterAttributes;
    } } });
  }
  const attrs = () => ({
    get size() { return size; },
    set size(value: number) {
      writes.push(value);
      const appliedDefault = frame.characters[0].styleRef.characterAttributes.size;
      if (!(options.refuseRestore && size !== 12 && value === 12)
        && !(options.styleDefaultBlocksSetter && size !== value && value === appliedDefault)) size = value;
    },
    textFont: font,
    autoLeading: !options.manualLeading,
    tracking: 31, horizontalScale: 95, baselineShift: 2,
    get leading() { return options.manualLeading ? leading : size * 1.2; },
  });
  const frame = {
    uuid: 'owned-frame', typename: 'TextFrame', parent: doc, editable: true, locked: false, hidden: false,
    contents, geometricBounds: [20, 220, 170, 120], visibleBounds: [20, 220, 170, 120],
    characters: Array.from(contents, () => ({
      characterAttributes: attrs(), styleRef: originalStyle,
      get characterStyles() {
        if (options.invalidateCharacterStyleQueries && collectionVersion > 0) throw new Error('the value would result in an illegal text range');
        return [appliedView(this.styleRef)];
      },
    })),
    textRange: { _fullFrameRange: true, contents, start: 0, end: contents.length, characterAttributes: attrs() },
    get lines() { return [{ end: (size > 14 || options.originalOverset) ? 10 : contents.length }]; },
  };
  const liveCharacters = frame.characters;
  Object.defineProperty(frame.textRange, 'characterStyles', { get() {
    if (options.invalidateOriginalWholeRange && collectionVersion > 0) throw new Error('the value would result in an illegal text range');
    return [...new Map(liveCharacters.map(ch => [ch.styleRef.name, appliedView(ch.styleRef)])).values()];
  } });
  function readFrameView() {
    const textRange = Object.create(frame.textRange);
    Object.defineProperty(textRange, 'characterStyles', { get() {
      if (options.lookupMode === 'wrong_style') return [{ name: 'FOREIGN_STYLE' }];
      return [...new Map(liveCharacters.map(ch => [ch.styleRef.name, appliedView(ch.styleRef)])).values()];
    } });
    return {
      ...frame, textRange,
      uuid: options.lookupMode === 'foreign' ? 'foreign-frame' : frame.uuid,
      characters: liveCharacters.map(ch => Object.create(ch, {
        characterStyles: { get() { return [appliedView(ch.styleRef)]; } },
        styleRef: { get() { return ch.styleRef; }, set(value) { ch.styleRef = value; } },
      })),
    };
  }
  Object.defineProperty(frame, 'characters', { get() {
    const version = collectionVersion;
    return new Proxy(liveCharacters, { get(target, property, receiver) {
      if (options.invalidateRangesOnStyleRemoval && version !== collectionVersion) throw new Error('the value would result in an illegal text range');
      return Reflect.get(target, property, receiver);
    } });
  } });
  let result: Record<string, any> | undefined;
  let publications = 0;
  function run(min = 40, max = 48) {
    runInNewContext(jsx, {
      app: { textFonts: [font] },
      preflightChecks: () => null,
      readParamsFile: () => ({ target_uuid: frame.uuid, min_font_size: min, max_font_size: max }),
      PARAMS_PATH: 'fixture-params', RESULT_PATH: 'fixture-result',
      findItemByUUID: (uuid: string) => uuid === frame.uuid ? frame : null,
      makeReadIdentityLookup: (owner: unknown, _limit: unknown, _stats: unknown, strict: boolean) => (uuid: string) => {
        lookups.push({ originalDocument: owner === doc, uuid, strict });
        return owner === doc && uuid === frame.uuid && options.lookupMode !== 'missing' ? { item: readFrameView() } : {};
      },
      getTextKind: () => 'area', jsonStringify: JSON.stringify,
      writeResultFile: (_path: string, value: Record<string, any>) => { publications++; result = value; },
    });
    assert.equal(publications, 1, 'exactly one final result');
    assert.ok(result);
    return JSON.parse(JSON.stringify(result)) as Record<string, any>;
  }
  return { frame, run, writes, mutations, lookups, temporaryStyles, originalStyle, size: () => size, documentDefinitionReadsAfterRemoval: () => documentDefinitionReadsAfterRemoval };
}

test('production JSX restores 12pt, contents, geometry and authored manual leading on no-fit', () => {
  const f = fixture({ manualLeading: true });
  const before = { contents: f.frame.contents, bounds: [...f.frame.geometricBounds], leading: f.frame.characters[0].characterAttributes.leading };
  const result = f.run();
  assert.equal(result.code, 'NO_FIT_IN_RANGE');
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(result.restoration.verified, true);
  assert.equal(result.restoration.restored_font_size, 12);
  assert.equal(result.restoration.font_size_second_read, 12);
  assert.equal(result.restoration.target_identity_revalidated, true);
  assert.equal(result.restoration.frame_geometry_unchanged, true);
  assert.equal(result.restoration.restored_has_text_overflow, false);
  assert.equal(f.size(), 12);
  assert.equal(f.frame.contents, before.contents);
  assert.deepEqual(f.frame.geometricBounds, before.bounds);
  assert.equal(f.frame.characters[0].characterAttributes.leading, before.leading);
  assert.equal(f.frame.characters[0].characterAttributes.autoLeading, false);
});

test('production JSX preserves original overflow when the original frame already overflowed', () => {
  const f = fixture({ originalOverset: true });
  const result = f.run();
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(result.restoration.restored_has_text_overflow, true);
  assert.equal(f.size(), 12);
});

test('production JSX never claims verified restoration if native size assignment does not take effect', () => {
  const f = fixture({ refuseRestore: true });
  const result = f.run();
  assert.equal(result.state, 'RESTORATION_UNVERIFIED');
  assert.equal(result.restoration.verified, false);
  assert.match(result.restoration.error, /rejects native restoration/);
  assert.equal(f.size(), 40);
  assert.equal(f.temporaryStyles.length, 0);
});

test('production JSX restores a style-default size without editing the shared style or clearing other formatting', () => {
  const f = fixture({ styleDefaultBlocksSetter: true, manualLeading: true });
  const originalStyleSize = f.originalStyle.characterAttributes.size;
  const before = f.frame.characters.map(x => ({
    tracking: x.characterAttributes.tracking, scale: x.characterAttributes.horizontalScale,
    shift: x.characterAttributes.baselineShift, leading: x.characterAttributes.leading,
  }));
  const result = f.run();
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(f.size(), 12);
  assert.equal(f.originalStyle.characterAttributes.size, originalStyleSize);
  assert.equal(f.temporaryStyles.length, 0);
  assert.ok(f.frame.characters.every(x => x.styleRef === f.originalStyle));
  assert.deepEqual(f.frame.characters.map(x => ({
    tracking: x.characterAttributes.tracking, scale: x.characterAttributes.horizontalScale,
    shift: x.characterAttributes.baselineShift, leading: x.characterAttributes.leading,
  })), before);
});

test('production JSX re-reads original character ranges after temporary style removal invalidates old ranges', () => {
  const f = fixture({ styleDefaultBlocksSetter: true, invalidateRangesOnStyleRemoval: true });
  const result = f.run();
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(result.restoration.font_size_second_read, 12);
  assert.equal(result.restoration.frame_geometry_unchanged, true);
  assert.equal(f.size(), 12);
  assert.equal(f.temporaryStyles.length, 0);
});

test('uniform style restoration uses a whole-range proof when individual style queries become illegal', () => {
  const f = fixture({ styleDefaultBlocksSetter: true, invalidateCharacterStyleQueries: true, invalidateOriginalWholeRange: true });
  const result = f.run();
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(result.restoration.verified, true);
  assert.equal(result.restoration.font_size_second_read, 12);
  assert.equal(f.temporaryStyles.length, 0);
  assert.ok(f.lookups.length >= 2);
  assert.ok(f.lookups.every(x => x.originalDocument && x.uuid === f.frame.uuid && x.strict));
  assert.equal(f.mutations.filter(x => x === 'restore_style_character').length, f.frame.contents.length);
  assert.equal(f.mutations.filter(x => x === 'restore_style_range').length, 0, 'retain the real-machine-proven restoration writes');
});

for (const lookupMode of ['missing', 'foreign', 'wrong_style'] as const) test(`final read ${lookupMode} cannot certify restoration`, () => {
  const f = fixture({ styleDefaultBlocksSetter: true, lookupMode });
  const result = f.run();
  assert.equal(result.state, 'RESTORATION_UNVERIFIED');
  assert.equal(result.restoration.verified, false);
  assert.ok(result.restoration.error);
});

test('final read matches the original applied-style view instead of an invalid document-definition view', () => {
  const f = fixture({ styleDefaultBlocksSetter: true, documentDefinitionAttributesInvalid: true });
  const result = f.run();
  assert.equal(result.state, 'ROLLBACK_VERIFIED');
  assert.equal(result.restoration.verified, true);
  assert.equal(f.size(), 12);
  assert.equal(f.documentDefinitionReadsAfterRemoval(), 0);
  assert.equal(f.mutations.filter(x => x === 'restore_style_character').length, 111);
  assert.equal(f.mutations.filter(x => x === 'restore_style_range').length, 0);
});

for (const failure of ['appliedStyleAttributesInvalid', 'corruptSharedDefaultOnRemoval'] as const) test(`final read ${failure} stays unverified`, () => {
  const f = fixture({ styleDefaultBlocksSetter: true, [failure]: true });
  const result = f.run();
  assert.equal(result.state, 'RESTORATION_UNVERIFIED');
  assert.equal(result.restoration.verified, false);
  assert.ok(result.restoration.error);
});

test('production JSX still fits normally and independently verifies the final font size twice', () => {
  const f = fixture();
  const result = f.run(8, 18);
  assert.equal(result.success, true);
  assert.ok(f.size() >= 8 && f.size() <= 14);
  assert.equal(result.verification.passed, true);
  assert.equal(result.verification.font_size_first_read, f.size());
  assert.equal(result.verification.font_size_second_read, f.size());
  assert.equal(result.verification.content_and_leading_unchanged, true);
  assert.equal(f.frame.characters[0].characterAttributes.autoLeading, true);
});

test('normal fitting can select the applied style default as the exact final size', () => {
  const f = fixture({ styleDefaultBlocksSetter: true, invalidateRangesOnStyleRemoval: true });
  const result = f.run(8, 12);
  assert.equal(result.success, true);
  assert.equal(result.fitted_font_size, 12);
  assert.equal(f.size(), 12);
  assert.equal(f.temporaryStyles.length, 0);
});
