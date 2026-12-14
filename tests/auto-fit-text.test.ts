import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { EXPLICIT_BOUNDS_JSX } from '../src/illustrator/core/ie3jp/tools/geometry.js';
import { businessOutcome } from '../src/executor/native-execution.js';
import { readFileSync } from 'node:fs';
import { createDesignProductionMcpServer } from '../src/mcp/server.js';
import { autoFitTextSchema } from '../src/illustrator/core/ie3jp/tools/modify/auto-fit-text.js';

const root = process.cwd();
const source = readFileSync(`${root}/src/illustrator/core/ie3jp/tools/modify/auto-fit-text.ts`, 'utf8');

test('auto_fit_text is registered with the exact Wave 1 schema', () => {
  const registered = (createDesignProductionMcpServer() as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  assert.ok(registered.auto_fit_text, 'auto_fit_text must be registered');
  assert.equal(autoFitTextSchema.safeParse({ target_uuid: 'uuid', min_font_size: 8, max_font_size: 12 }).success, true);
  assert.equal(autoFitTextSchema.safeParse({ target_uuid: 'uuid', min_font_size: 12, max_font_size: 8 }).success, false);
  assert.equal(autoFitTextSchema.safeParse({ target_uuid: 'uuid', min_font_size: 0, max_font_size: 8 }).success, false);
  assert.equal(autoFitTextSchema.safeParse({ target_uuid: 'uuid', min_font_size: 8, max_font_size: 12, mode: 'fill' }).success, false);
});

// Execute the actual production JSX template against a modeled Illustrator DOM.
const match = source.match(/const jsxCode = `([\s\S]*?)\n`;/);
assert.ok(match);
const script = match[1].replace('${EXPLICIT_BOUNDS_JSX}', EXPLICIT_BOUNDS_JSX).replaceAll('\\\\r', '\\r');
const input = { target_uuid: 'target', min_font_size: 40, max_font_size: 48 };

function run(scenario: string) {
  let output: Record<string, unknown> | undefined;
  const status = { writes: 0, probes: 0, closed: false, minimumReads: 0 };
  const docs: any[] = [];
  const app: any = { documents: docs, textFonts: [{ name: 'FixtureFont' }] };
  function doc() {
    const d: any = { typename: 'Document', documentColorSpace: 'RGB', pageItems: [], saved: true,
      characterStyles: [], paragraphStyles: [] };
    d.activeLayer = { typename:'Layer', parent:d };
    docs.push(d);
    app.activeDocument = d;
    return d;
  }
  const original = doc();
  function frame(d: any, copy: boolean) {
    let size = 12;
    let assigned = false;
    // Captured from the single-frame Illustrator 31 QA sample.
    const hostEnum = (name: string) => ({ toString: () => name, valueOf() { return this; } });
    const paragraphAttributes = {
      justification: hostEnum('Justification.LEFT'),
      singleWordJustification: hostEnum('Justification.FULLJUSTIFY'),
      firstLineIndent: 0,
      leftIndent: 0,
      rightIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      hyphenation: false,
      hyphenateCapitalizedWords: true,
      hyphenationPreference: 0.5,
      hyphenationZone: 36,
      maximumConsecutiveHyphens: 0,
      minimumBeforeHyphen: 2,
      minimumAfterHyphen: 2,
      desiredWordSpacing: 100,
      minimumWordSpacing: 80.0000011920929,
      maximumWordSpacing: 133.000004291534,
      desiredLetterSpacing: 0,
      minimumLetterSpacing: 0,
      maximumLetterSpacing: 0,
      desiredGlyphScaling: 100,
      minimumGlyphScaling: 100,
      maximumGlyphScaling: 100,
      everyLineComposer: false,
      autoLeadingAmount: 120.000004768372,
      leadingType: hostEnum('AutoLeadingType.BOTTOMTOBOTTOM'),
      bunriKinshi: false,
      kinsokuOrder: hostEnum('KinsokuOrderEnum.PUSHIN'),
      kurikaeshiMojiShori: false,
      get mojikumi(): string {
        if (scenario === 'bad-paragraph') throw Error('unreadable paragraph');
        throw Error('the requested attribute is undefined for the text range');
      }
    };
    const attr = {
      leading: 14.4000005722046,
      autoLeading: true,
      tracking: 0,
      horizontalScale: 100,
      verticalScale: 100,
      baselineShift: 0,
      rotation: 0,
      underline: false,
      strikeThrough: false,
      noBreak: false,
      language: hostEnum('LanguageType.ENGLISH'),
      Tsume: 0,
      akiLeft: -1,
      akiRight: -1,
      proportionalMetrics: false,
      overprintFill: false,
      overprintStroke: false,
      ligature: true,
      discretionaryLigature: false,
      contextualLigature: true,
      fractions: false,
      ordinals: false,
      swash: false,
      titling: false,
      connectionForms: true,
      stylisticAlternates: false,
      alternateGlyphs: hostEnum('AlternateGlyphsForm.DEFAULTFORM'),
      figureStyle: hostEnum('FigureStyleType.DEFAULTFIGURESTYLE'),
      strokeWeight: 1,
      capitalization: hostEnum('FontCapsOption.NORMALCAPS'),
      baselinePosition: hostEnum('FontBaselineOption.NORMALBASELINE'),
      kerningMethod: hostEnum('AutoKernType.AUTO'),
      textFont:app.textFonts[0],
      fillColor:{ typename:'NoColor' } as { typename:string, [key:string]:unknown }, strokeColor:{ typename:'NoColor' } as { typename:string, [key:string]:unknown },
      get size() { return size; }, set size(value: number) {
        if (copy) status.probes++;
        else { assert.ok(status.closed); status.writes++; }
        if (copy && assigned && scenario === 'sticky') return;
        assigned = true;
        size = value;
        if (!copy && scenario === 'commit') throw Error('unverified setter');
      } };
    const lab = { typename:'LabColor', l:50, a:4, b:copy && scenario === 'lab-drift' ? 7 : 6 };
    if (scenario.startsWith('lab')) attr.fillColor = lab;
    if (scenario.startsWith('spot')) attr.strokeColor = { typename:'SpotColor', tint:copy && scenario === 'spot-tint' ? 98 : 99,
      spot:{ name:'Brand', colorType:hostEnum('ColorModel.SPOT'), spotKind:hostEnum('SpotColorKind.SPOTLAB'),
        getInternalColor:() => [50,4,copy && scenario === 'spot-definition' ? 7 : 6], color:lab } };
    if (scenario === 'bad-channel') attr.fillColor = { typename:'GrayColor', gray:NaN };
    if (scenario === 'pattern') attr.fillColor = { typename:'PatternColor' };
    if (scenario === 'wrong-enum') attr.language = hostEnum('PointType.CORNER');
    if (scenario === 'enum-drift' && copy) attr.language = hostEnum('LanguageType.FRENCH');
    const contents = 'Illustrator fixture';
    const range = { contents, start:0, end:contents.length, characterAttributes:attr,
      get characterStyles() {
        return [{name:scenario === 'style-changed' && size !== 12 ? 'Changed' : 'Body'}];
      }, paragraphStyles:[],
      getLocalCharOverridesJSON:() => {
        if (!scenario.startsWith('style-')) return JSON.stringify({ size });
        if (size === 12) return scenario === 'style-authored' ? '{"styleName":"Body"}' : '{}';
        const styleName = scenario === 'style-other' ? 'Other' : Buffer.from('新建字符样式').toString('latin1');
        return JSON.stringify({ size, styleName, ...(scenario === 'style-extra' ? { tracking:1 } : {}) });
      }, getLocalParaOverridesJSON:() => '{}' };
    const point = (x: number, y: number) => ({ pointType:hostEnum('PointType.CORNER'), anchor:[x,y], leftDirection:[x,y], rightDirection:[x,y] });
    Object.defineProperty(range, 'kerning', { get() {
      if (scenario === 'bad-kerning') throw Error('reader failed');
      if (scenario === 'manual-drift' && copy) return 0;
      throw Error('There is no manual kerning amount set at this location');
    } });
    const item = {
      orientation: hostEnum('TextOrientation.HORIZONTAL'),
      rowCount: 1,
      rowGutter: 18,
      columnCount: 1,
      columnGutter: 18,
      flowLinksHorizontally: true,
      opticalAlignment: false,
      spacing: 0,
      typename:'TextFrame', uuid:copy ? 'copy' : 'target', parent:d.activeLayer,
      wrapped:false, layer:d.activeLayer, editable:true, hidden:false, locked:false, contents,
      story:{ textFrames:[] as unknown[] }, previousFrame:null,
      get nextFrame(): unknown {
        if (scenario === 'unknown-link') throw Error('unreadable link');
        if (scenario === 'foreign-link') return { typename:'TextFrame', uuid:'foreign', parent:d.activeLayer };
        return scenario === 'self-link' ? this : null;
      },
      geometricBounds:[0,100,copy && scenario === 'dimensions' ? 149 : 150,0], visibleBounds:[0,100,150,0], characters:[range],
      paragraphs:[{ ...range, paragraphAttributes }], textRange:range,
      matrix:{ mValueA:1, mValueB:0, mValueC:0, mValueD:1 },
      textPath:{ closed:true, pathPoints:[point(0,0),point(150,0),point(150,100),point(0,100)] },
      get lines() {
        if (copy && scenario === 'false-no-fit' && size === 40) {
          status.minimumReads = status.minimumReads + 1;
          if (status.minimumReads === 1) return [];
        }
        if (copy && scenario === 'mismatch') return [{ start:0, end:1, contents:'I' }];
        return size > (scenario === 'no-fit' ? 39 : 44) ? [] : [range];
      },
      remove() {
        assert.ok(copy && d !== original);
        d.pageItems.splice(d.pageItems.indexOf(this), 1);
      },
      duplicate(layer: any) {
        if (scenario === 'copy') throw Error('copy failed');
        return frame(layer.parent, true);
      } };
    item.story.textFrames.push(scenario === 'wrong-member' ? 1 : item);
    if (scenario === 'thread') item.story.textFrames.push({ typename:'TextFrame', uuid:'another' });
    d.pageItems.push(item);
    return item;
  }
  const target = frame(original, false);
  if (scenario.startsWith('wrap-')) {
    const other = { typename:'Layer', parent:original };
    original.layers = [original.activeLayer, other];
    original.pageItems.push({ wrapped:scenario === 'wrap-unknown' ? undefined : true,
      layer:scenario === 'wrap-other' ? other : scenario === 'wrap-orphan' ? {} : original.activeLayer });
  }
  app.documents.add = () => {
    if (scenario === "foreign") return original;
    const scratch = doc();
    scratch.close = () => {
      if (scenario === 'cleanup') throw Error('close failed');
      docs.pop();
      app.activeDocument = scenario === 'document' ? {} : original;
      status.closed = true;
      if (scenario === 'identity') target.uuid = 'replacement';
    };
    return scratch;
  };
  runInNewContext(script, {
    app, ElementPlacement:{ PLACEATEND:1 }, SaveOptions:{ DONOTSAVECHANGES:1 }, PARAMS_PATH:'input', RESULT_PATH:'output',
    getTextKind:() => 'area', preflightChecks:() => null, readParamsFile:() => input,
    writeResultFile:(_path: string, result: Record<string, unknown>) => { output = result; },
    makeReadIdentityLookup:() => (id: string) => target.uuid === id ? { item:target } : {},
    _getNativeUUID:(item: typeof target) => item.uuid, readItemIdentity:(item: typeof target) => ({ uuid:item.uuid }),
    jsonStringify:JSON.stringify, jsonParse:JSON.parse,
  });
  assert.ok(output);
  return { output, ...status, size:target.textRange.characterAttributes.size };
}

for (const [scenario, code, outcome] of [
  ['no-fit', 'NO_FIT_IN_RANGE', 'FAILED'], ['copy', 'ISOLATED_MEASUREMENT_FAILED', 'FAILED'],
  ['mismatch', 'COPY_LAYOUT_NOT_EQUIVALENT', 'FAILED'], ['cleanup', 'TEMP_DOCUMENT_CLEANUP_UNVERIFIED', 'UNKNOWN'],
  ['foreign', 'TEMP_DOCUMENT_CLEANUP_UNVERIFIED', 'UNKNOWN'], ['document', 'ORIGINAL_TARGET_CHANGED', 'UNKNOWN'], ['identity', 'ORIGINAL_TARGET_CHANGED', 'UNKNOWN'],
  ['commit', 'FINAL_VERIFICATION_FAILED', 'UNKNOWN'], ['success', undefined, 'SUCCESS'],
] as const) {
  test(`auto_fit_text isolation: ${scenario}`, () => {
    const { output, writes, probes, closed, size } = run(scenario);
    assert.equal(output.code, code);
    assert.equal(writes, scenario === 'success' || scenario === 'commit' ? 1 : 0);
    assert.equal(output.original_writes, writes);
    if (!writes) assert.equal(size, 12);
    assert.equal(closed, scenario !== 'cleanup' && scenario !== 'foreign');
    if (scenario === 'success') { assert.equal(output.success, true); assert.ok(probes > 1); assert.ok(size >= 40 && size <= 44); }
    const call = { tool:'auto_fit_text', input, businessStages:1 };
    assert.equal(businessOutcome(call, { type:'returned', payload:output }, true), outcome);
    assert.equal(businessOutcome(call, { type:'returned', payload:{ ...output, temp_document_cleanup:'UNVERIFIED' } }, true), 'UNKNOWN');
    assert.equal(businessOutcome(call, { type:'returned', payload:{ ...output, target_uuid:'foreign' } }, true), 'UNKNOWN');
  });
}

test('existing typography tools remain isolated from auto_fit_text', () => {
  const typography = readFileSync(`${root}/src/illustrator/core/ie3jp/tools/typography-core.ts`, 'utf8');
  assert.doesNotMatch(typography, /auto_fit_text/);
  assert.match(typography, /set_typography/);
  assert.match(typography, /get_typography_metrics/);
});

test('independent measurement requires matching Story membership, link identity and copy dimensions', () => {
  for (const scenario of ['unknown-link', 'foreign-link', 'wrong-member', 'thread']) {
    const { output, writes, probes, closed } = run(scenario);
    assert.deepEqual([output.code, output.temp_document_cleanup, writes, probes, closed],
      ['ISOLATION_UNSUPPORTED', 'NOT_CREATED', 0, 0, false], scenario);
  }
  assert.equal(run('self-link').output.success, true);
  const unstable = run('false-no-fit');
  assert.deepEqual([unstable.output.code, unstable.closed, unstable.writes], ['ISOLATED_MEASUREMENT_FAILED', true, 0]);
  const resized = run('dimensions');
  assert.deepEqual([resized.output.code, resized.closed, resized.writes], ['COPY_LAYOUT_NOT_EQUIVALENT', true, 0]);
});

test('host enums, unset values and genuine read errors stay distinct', () => {
  for (const scenario of ['wrong-enum', 'bad-kerning', 'bad-paragraph']) {
    const result = run(scenario);
    assert.deepEqual([result.output.code, result.writes, result.probes], ['ISOLATION_UNSUPPORTED', 0, 0]);
  }
  for (const scenario of ['enum-drift', 'manual-drift']) {
    const result = run(scenario);
    assert.deepEqual([result.output.code, result.writes, result.probes, result.closed],
      ['COPY_LAYOUT_NOT_EQUIVALENT', 0, 0, true]);
  }
});

test('only the observed size-generated style marker is equivalent with unchanged applied styles', () => {
  const good = run('style-generated');
  assert.deepEqual([good.output.success, good.writes], [true, 1]);
  for (const scenario of ['style-authored','style-other','style-extra','style-changed']) {
    const result = run(scenario);
    assert.deepEqual([result.output.code, result.writes, result.closed], ['ISOLATED_MEASUREMENT_FAILED', 0, true], scenario);
  }
});

test('candidate measurements are independent when repeated range assignments retain the previous size', () => {
  const result = run('sticky');
  assert.equal(result.output.success, true);
  assert.equal(result.writes, 1);
  assert.equal(result.size, 44);
});

test('disjoint wrap layers and verifiable Lab and spot paint permit fitting', () => {
  for (const scenario of ['wrap-other','lab','spot']) {
    const r = run(scenario);
    assert.equal(r.output.success,true,scenario);
    assert.equal(r.writes,1);
    assert.equal(r.closed,true);
  }
});
test('ambiguous wrap or paint cannot authorize measurement', () => {
  for (const scenario of ['wrap-same','wrap-unknown','wrap-orphan','bad-channel','pattern']) {
    const r = run(scenario);
    assert.equal(r.output.code,'ISOLATION_UNSUPPORTED',scenario);
    assert.equal(r.writes + r.probes,0);
  }
});
test('copy must preserve Lab channels, spot tint and underlying definition', () => {
  for (const scenario of ['lab-drift','spot-tint','spot-definition']) {
    const r = run(scenario);
    assert.equal(r.output.code,'COPY_LAYOUT_NOT_EQUIVALENT',scenario);
    assert.equal(r.writes + r.probes,0);
    assert.ok(r.closed);
  }
});
