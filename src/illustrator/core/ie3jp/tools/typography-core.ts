import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { objectReferencesSchema, requireBoundObjectReferences } from './object-reference.js';
import { currentDocumentBinding, documentWriteTargetSchema, SMART_TEXT_BINDING_UNSUPPORTED } from './document-identity.js';
import { executeToolJsx } from './tool-executor.js';
import { colorSchema, coerceBoolean, READ_ANNOTATIONS, WRITE_ANNOTATIONS } from './modify/shared.js';
import { SCRIPT_CLASSIFIER_JSX } from './typography-script-rules.js';
import { TYPOGRAPHY_READ_JSX, typographyReadFields } from './typography-read.js';
import { createSmartTextAutoFlowIllustratorAdapter, SMART_TEXT_OPERATION_TIMEOUT_MS } from '../../smart-text-auto-flow/illustrator-adapter.js';
import { formattedMutationSucceeded, mutationsForTypography } from '../../smart-text-auto-flow/mutation-descriptors.js';
import { executeSmartTextMutation } from '../../smart-text-auto-flow/transaction.js';
import { formatToolResult } from './tool-executor.js';

/*
 * Typography deliberately has one batch reader and one batch writer.  The reader
 * mirrors the locally captured official GetTypographyMetrics payload; the writer
 * is a direct Classic DOM layer, not an imitation of an official write tool.
 */

const uuids = z.array(z.string()).min(1).describe('Text-frame UUIDs. Pass every target in one array, including one target.');
const allStories = coerceBoolean.optional().describe('When true, target every Story in the active document. Use this for document-wide typography so the operation does not depend on TextFrame collection wrappers or PageItem UUIDs. Do not combine with uuids.');
const numberValue = z.number().finite();

const characterSchema = z.object({
  font_family: z.string().min(1).optional(),
  font_style: z.string().min(1).optional(),
  font_name: z.string().min(1).optional().describe('Exact Illustrator textFont name; takes precedence over family/style.'),
  font_size: numberValue.positive().optional(),
  leading: numberValue.positive().optional().describe('Manual leading in points. Supplying it disables auto_leading unless auto_leading is explicitly supplied.'),
  auto_leading: coerceBoolean.optional(),
  tracking: numberValue.optional(),
  kerning: numberValue.optional().describe('Manual kerning value in 1/1000 em. Applied to each character range.'),
  kerning_method: z.enum(['auto', 'optical', 'metrics', 'none']).optional(),
  horizontal_scale: numberValue.positive().optional(),
  vertical_scale: numberValue.positive().optional(),
  baseline_shift: numberValue.optional(),
  rotation: numberValue.optional(),
  capitalization: z.enum(['normal', 'all_caps', 'small_caps', 'all_small_caps']).optional(),
  baseline_position: z.enum(['normal', 'superscript', 'subscript']).optional(),
  underline: coerceBoolean.optional(),
  strike_through: coerceBoolean.optional(),
  no_break: coerceBoolean.optional(),
  language: z.string().min(1).optional(),
  tsume: numberValue.min(0).max(100).optional(),
  aki_left: numberValue.optional(),
  aki_right: numberValue.optional(),
  proportional_metrics: coerceBoolean.optional(),
  fill: colorSchema,
  stroke: colorSchema,
  stroke_weight: numberValue.min(0).optional(),
  overprint_fill: coerceBoolean.optional(),
  overprint_stroke: coerceBoolean.optional(),
  ligature: coerceBoolean.optional(),
  discretionary_ligature: coerceBoolean.optional(),
  contextual_ligature: coerceBoolean.optional(),
  fractions: coerceBoolean.optional(),
  ordinals: coerceBoolean.optional(),
  swash: coerceBoolean.optional(),
  titling: coerceBoolean.optional(),
  connection_forms: coerceBoolean.optional(),
  stylistic_alternates: coerceBoolean.optional(),
  alternate_glyphs: z.string().optional(),
  figure_style: z.string().optional(),
}).strict();

const paragraphSchema = z.object({
  paragraph_alignment: z.enum(['left', 'center', 'right', 'justify_last_left', 'justify_last_center', 'justify_last_right', 'justify_all']).optional(),
  first_line_indent: numberValue.optional(),
  left_indent: numberValue.optional(),
  right_indent: numberValue.optional(),
  space_before: numberValue.optional(),
  space_after: numberValue.optional(),
  hyphenation: coerceBoolean.optional(),
  hyphenate_capitalized_words: coerceBoolean.optional(),
  hyphenate_limit: numberValue.int().min(0).optional(),
  hyphenation_preference: numberValue.optional(),
  hyphenation_zone: numberValue.optional(),
  maximum_consecutive_hyphens: numberValue.int().min(0).optional(),
  minimum_before_hyphen: numberValue.int().min(0).optional(),
  minimum_after_hyphen: numberValue.int().min(0).optional(),
  minimum_word_length: numberValue.int().min(0).optional(),
  single_word_justification: z.enum(['left', 'center', 'right', 'justify_last_left', 'justify_last_center', 'justify_last_right', 'justify_all']).optional(),
  desired_word_spacing: numberValue.optional(), minimum_word_spacing: numberValue.optional(), maximum_word_spacing: numberValue.optional(),
  desired_letter_spacing: numberValue.optional(), minimum_letter_spacing: numberValue.optional(), maximum_letter_spacing: numberValue.optional(),
  desired_glyph_scaling: numberValue.optional(), minimum_glyph_scaling: numberValue.optional(), maximum_glyph_scaling: numberValue.optional(),
  every_line_composer: coerceBoolean.optional(),
  auto_leading_amount: numberValue.optional(),
  leading_type: z.enum(['bottom_to_bottom', 'top_to_top']).optional(),
  bunri_kinshi: coerceBoolean.optional(),
  kinsoku_order: z.number().int().optional(),
  kurikaeshi_moji_shori: coerceBoolean.optional(),
  mojikumi: z.string().optional(),
}).strict();

export const scriptRuleSchema = characterSchema.superRefine((rule, context) => {
  const hasFontRequest = Boolean(rule.font_name || rule.font_family || rule.font_style);
  if (hasFontRequest && !rule.font_name && !(rule.font_family && rule.font_style)) {
    context.addIssue({
      code: 'custom',
      message: 'Specify font_name or both font_family and font_style for script_rules.',
      path: ['font_family'],
    });
  }
});

export const scriptRulesSchema = z.object({
  han: scriptRuleSchema.optional(),
  latin: scriptRuleSchema.optional(),
}).strict();

export const typographyMetricsJsx = `
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  var params=readParamsFile(PARAMS_PATH), doc=app.activeDocument;
  ${SCRIPT_CLASSIFIER_JSX}
  ${TYPOGRAPHY_READ_JSX}
  var stats=dpmTypographyDiagnostics(), readFont=dpmFontReader(stats);
  var selected=null;
  if (params.fields) {
    selected={};
    for (var f=0; f<params.fields.length; f++) selected["$"+params.fields[f]]=true;
  }
  function wants(field) { return selected === null || selected["$"+field] === true; }
  function included(fields) {
    var result=[];
    for (var i=0; i<fields.length; i++) if (wants(fields[i][0])) result.push(fields[i]);
    return result;
  }
  var charFields=included([
    ['font_caps','capitalization',dpmCaps],['font_size','size',dpmNumber],['tracking','tracking',dpmNumber],
    ['kerning','kerningMethod',dpmKern],['leading','leading',dpmNumber],['auto_leading','autoLeading',dpmBoolean],
    ['baseline_shift','baselineShift',dpmNumber],['horizontal_scale','horizontalScale',dpmNumber],
    ['vertical_scale','verticalScale',dpmNumber],['rotation','rotation',dpmNumber]
  ]);
  var paraFields=included([
    ['paragraph_alignment','justification',dpmJustify],['leading_type','leadingType',dpmLeadingType],
    ['space_before','spaceBefore',dpmNumber],['space_after','spaceAfter',dpmNumber],
    ['auto_leading_amount','autoLeadingAmount',dpmNumber]
  ]);
  var fontFields=[], possibleFonts=['font_name','font_family','font_style','is_font_missing'];
  for (var f=0; f<possibleFonts.length; f++) if (wants(possibleFonts[f])) fontFields.push(possibleFonts[f]);
  var needFont=wants('font_runs') || wants('script_runs') || fontFields.length > 0;
  var checkFont=wants('font_runs') || wants('script_runs') || wants('is_font_missing');
  var needCharacters=needFont || charFields.length > 0;

  function metric(target, uuid, storyIndex, identity) {
    var statuses={}, collectionStatuses={}, coverage={}, mixed=[], properties={field_status:statuses};
    function summarize(key, value, total) {
      var status=dpmFieldStatus(value,total);
      statuses[key]=status;
      if (value.differs) mixed.push(key);
      properties[key]=status === 'UNIFORM' ? value.value : null;
      if (status === 'PARTIAL' || status === 'UNAVAILABLE') coverage[key]={observed:value.observed,total:total};
    }
    function scalar(key, value) {
      if (!wants(key)) return;
      var entry=dpmCoverage(); dpmObserveField(entry,value); summarize(key,entry,1);
    }
    function collectionStatus(key, observed, total) {
      if (!wants(key)) return;
      if (total === 0 || (total !== null && observed === total)) collectionStatuses[key]='COMPLETE';
      else if (observed > 0) collectionStatuses[key]='PARTIAL';
      else collectionStatuses[key]='UNAVAILABLE';
      if (collectionStatuses[key] !== 'COMPLETE') coverage[key]={observed:observed,total:total};
    }
    var range=dpmReadValue(target,'textRange');
    if (wants('text_length') || wants('text_content')) {
      var content=dpmString(dpmReadValue(target,'contents'));
      if (content === undefined) content=dpmString(dpmReadValue(range,'contents'));
      scalar('text_content',content);
      scalar('text_length',content === undefined ? undefined : content.length);
    }
    if (wants('has_text_overflow')) {
      var overflow=dpmOverflow(target);
      scalar('has_text_overflow',overflow.value);
      properties.overflow_source=overflow.source;
    }
    scalar('is_font_embeddable',undefined);
    if (needCharacters) {
      var chars=dpmReadValue(target,'characters');
      if (!chars) chars=dpmReadValue(range,'characters');
      var count=dpmNumber(dpmReadValue(chars,'length'));
      var tallies=[], fonts=[], unique={}, scriptInput=[], scriptFonts=[], charFailures=[];
      var charSeen=0, fontSeen=0, scriptSeen=0;
      var insertion=count === 0;
      var span=insertion ? 1 : count;
      var ci;
      for (ci=0; ci<charFields.length+fontFields.length; ci++) tallies.push(dpmCoverage());
      for (ci=0; ci<span; ci++) {
        var ch=insertion ? range : dpmReadCharacter(chars,ci,stats);
        var attrs=dpmReadValue(ch,'characterAttributes');
        if (!attrs && charFailures.length < 64) charFailures.push({character_index:insertion?null:ci,reason:'Character attributes unavailable'});
        if (attrs) charSeen++;
        // Snapshot scalar values while this character's native wrapper is current.
        for (var k=0; k<charFields.length; k++) {
          var field=charFields[k];
          dpmObserveField(tallies[k],field[2](dpmReadValue(attrs,field[1])));
        }
        var font=needFont ? readFont(attrs,checkFont) : null;
        if (font) {
          for (var k=0; k<fontFields.length; k++) dpmObserveField(tallies[charFields.length+k],font[fontFields[k]]);
          if (!insertion && font.font_name && font.font_family && font.font_style) {
            fontSeen++;
            var key='$'+font.font_name;
            if (wants('font_runs') && !unique[key]) {
              unique[key]=true;
              fonts.push({font_name:font.font_name,font_family:font.font_family,font_style:font.font_style,
                is_font_missing:font.is_font_missing,is_font_embeddable:null,embeddable_status:'NOT_EXPOSED_BY_CLASSIC_DOM'});
            }
          }
        }
        if (!insertion && wants('script_runs')) {
          var contents=dpmString(dpmReadValue(ch,'contents'));
          scriptInput.push({contents:contents});
          scriptFonts.push(font);
        }
      }
      properties.character_count=count === undefined ? null : count;
      properties.character_scope=insertion ? 'insertion' : 'characters';
      for (var k=0; k<charFields.length; k++) summarize(charFields[k][0],tallies[k],span === undefined ? null : span);
      for (var k=0; k<fontFields.length; k++) summarize(fontFields[k],tallies[charFields.length+k],span === undefined ? null : span);
      if (wants('font_runs')) {
        properties.font_runs=fonts;
        collectionStatus('font_runs',fontSeen,count === undefined ? null : count);
      }
      if (wants('script_runs')) {
        var runs=[], active=null, lastKey=null;
        for (var k=0; k<scriptInput.length; k++) {
          var script=dpmClassifyTextCharacter(scriptInput,k);
          var runFont=scriptFonts[k];
          var classified=script==='han' || script==='latin';
          var readable=scriptInput[k].contents !== undefined && (!classified || (runFont && runFont.font_name && runFont.font_family && runFont.font_style));
          if (readable) scriptSeen++;
          if (!classified || !readable) { active=null; continue; }
          var key=script+'|'+runFont.font_name;
          if (active && key===lastKey && active.end===k) active.end=k+1;
          else {
            active={script:script,start:k,end:k+1,font_name:runFont.font_name,font_family:runFont.font_family,
              font_style:runFont.font_style,is_font_missing:runFont.is_font_missing};
            runs.push(active); lastKey=key;
          }
        }
        properties.script_runs=runs;
        collectionStatus('script_runs',scriptSeen,count === undefined ? null : count);
      }
      if (span === undefined || charSeen < span) {
        properties.character_metrics_partial=true;
        properties.character_read_failures=charFailures;
      }
    }
    if (paraFields.length) {
      var paragraphs=dpmReadValue(target,'paragraphs');
      if (!paragraphs) paragraphs=dpmReadValue(range,'paragraphs');
      var count=dpmNumber(dpmReadValue(paragraphs,'length')), tallies=[], failures=[];
      var paraSeen=0;
      for (var k=0; k<paraFields.length; k++) tallies.push(dpmCoverage());
      for (var p=0; p<count; p++) {
        var attrs=dpmReadValue(dpmReadValue(paragraphs,p),'paragraphAttributes');
        if (!attrs && failures.length < 64) failures.push({paragraph_index:p,reason:'Paragraph attributes unavailable'});
        if (attrs) paraSeen++;
        for (var k=0; k<paraFields.length; k++) {
          var field=paraFields[k];
          dpmObserveField(tallies[k],field[2](dpmReadValue(attrs,field[1])));
        }
      }
      properties.paragraph_count=count === undefined ? null : count;
      for (var k=0; k<paraFields.length; k++) summarize(paraFields[k][0],tallies[k],count === undefined ? null : count);
      if (count === undefined || paraSeen < count) {
        properties.paragraph_metrics_partial=true; properties.paragraph_read_failures=failures;
      }
    }
    if (wants('font_runs') || wants('script_runs')) properties.collection_status=collectionStatuses;
    for (var name in coverage) { properties.field_coverage=coverage; break; }
    if (mixed.length) properties.mixed_fields=mixed;
    var result={uuid:uuid,properties:properties};
    if (identity) result.identity_status=identity;
    if (typeof storyIndex === 'number') result.story_index=storyIndex;
    return result;
  }
  var out=[], failed=[], ids=params.uuids || [], stories=params.all_stories===true;
  if ((stories && ids.length) || (!stories && !ids.length)) {
    var message=stories ? 'Specify either all_stories=true or uuids, not both.' : 'Provide uuids or set all_stories=true.';
    writeResultFile(RESULT_PATH,{error:true,message:message});
  } else {
    var targets=stories ? doc.stories : ids, lookup=stories ? null : makeReadIdentityLookup(doc);
    var count=targets.length;
    for (var i=0; i<count; i++) {
      var failure=stories ? {story_index:i} : {uuid:ids[i]};
      try {
        if (stories) out.push(metric(targets[i],null,i,null));
        else {
          var resolved=lookup(ids[i]);
          if (!resolved.item) { failure.code=resolved.code; throw new Error('No uniquely identifiable object found matching UUID'); }
          if (resolved.item.typename !== 'TextFrame') throw new Error('Object is not a TextFrame');
          out.push(metric(resolved.item,ids[i],null,readItemIdentity(resolved.item).identity_status));
        }
      } catch (e) { failure.reason=e.message; failed.push(failure); }
    }
    writeResultFile(RESULT_PATH,{success:failed.length===0,
      details:{requested_count:count,returned_count:out.length,failed_count:failed.length,target_mode:stories?'all_stories':'uuids'},
      typography_metrics:out,failed_objects:failed,read_stats:stats});
  }
} catch (e) { writeResultFile(RESULT_PATH,{error:true,message:'get_typography_metrics failed: '+e.message,line:e.line}); }
`;

const writeJsx = `
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  var params = readParamsFile(PARAMS_PATH);
  var pinned = typeof __dpmBoundDocument !== "undefined" && __dpmBoundDocument;
  var doc = pinned || app.activeDocument;
  function safeGet(o, p) { try { return o[p]; } catch (_) { return undefined; } }
  ${SCRIPT_CLASSIFIER_JSX}
  function makeColor(c) { if (!c || c.type === 'none') return new NoColor(); if (c.type === 'rgb') { var rgb = new RGBColor(); rgb.red=c.r; rgb.green=c.g; rgb.blue=c.b; return rgb; } if (c.type === 'cmyk') { var cmyk = new CMYKColor(); cmyk.cyan=c.c; cmyk.magenta=c.m; cmyk.yellow=c.y; cmyk.black=c.k; return cmyk; } var gray = new GrayColor(); gray.gray=c.value; return gray; }
  function colorValue(c) { try { return colorToObject(c); } catch (_) { return null; } }
  function enumValue(group, value) {
    if (group === 'kerning') { if (value === 'auto') return AutoKernType.AUTO; if (value === 'optical') return AutoKernType.OPTICAL; if (value === 'metrics') return AutoKernType.METRICSROMANONLY; return AutoKernType.NOAUTOKERN; }
    if (group === 'caps') { if (value === 'all_caps') return FontCapsOption.ALLCAPS; if (value === 'small_caps') return FontCapsOption.SMALLCAPS; if (value === 'all_small_caps') return FontCapsOption.ALLSMALLCAPS; return FontCapsOption.NORMALCAPS; }
    if (group === 'baseline') { if (value === 'superscript') return FontBaselineOption.SUPERSCRIPT; if (value === 'subscript') return FontBaselineOption.SUBSCRIPT; return FontBaselineOption.NORMALBASELINE; }
    if (group === 'justify') { if (value === 'left') return Justification.LEFT; if (value === 'center') return Justification.CENTER; if (value === 'right') return Justification.RIGHT; if (value === 'justify_last_left') return Justification.FULLJUSTIFYLASTLINELEFT; if (value === 'justify_last_center') return Justification.FULLJUSTIFYLASTLINECENTER; if (value === 'justify_last_right') return Justification.FULLJUSTIFYLASTLINERIGHT; return Justification.FULLJUSTIFY; }
    if (group === 'leading') return value === 'top_to_top' ? AutoLeadingType.TOPTOTOP : AutoLeadingType.BOTTOMTOBOTTOM;
  }
  function resolveFont(c, current) {
    if (!c.font_name && !c.font_family) return current;
    for (var i = 0; i < app.textFonts.length; i++) { var f = app.textFonts[i]; if (c.font_name && f.name === c.font_name) return f; if (!c.font_name && f.family === c.font_family && (!c.font_style || f.style === c.font_style)) return f; }
    return null;
  }
  function valueFor(key, value) { if (key === 'fillColor' || key === 'strokeColor') return makeColor(value); if (key === 'kerningMethod') return enumValue('kerning', value); if (key === 'capitalization') return enumValue('caps', value); if (key === 'baselinePosition') return enumValue('baseline', value); if (key === 'justification') return enumValue('justify', value); if (key === 'leadingType') return enumValue('leading', value); return value; }
  function reportValue(attrs, key) { var v = safeGet(attrs, key); if (key === 'fillColor' || key === 'strokeColor') return colorValue(v); try { if (key === 'kerningMethod') { if (v === AutoKernType.AUTO) return 'auto'; if (v === AutoKernType.OPTICAL) return 'optical'; if (v === AutoKernType.METRICSROMANONLY) return 'metrics'; if (v === AutoKernType.NOAUTOKERN) return 'none'; } if (key === 'capitalization') { if (v === FontCapsOption.ALLCAPS) return 'all_caps'; if (v === FontCapsOption.SMALLCAPS) return 'small_caps'; if (v === FontCapsOption.ALLSMALLCAPS) return 'all_small_caps'; return 'normal'; } if (key === 'baselinePosition') { if (v === FontBaselineOption.SUPERSCRIPT) return 'superscript'; if (v === FontBaselineOption.SUBSCRIPT) return 'subscript'; return 'normal'; } if (key === 'justification') { if (v === Justification.LEFT) return 'left'; if (v === Justification.CENTER) return 'center'; if (v === Justification.RIGHT) return 'right'; if (v === Justification.FULLJUSTIFYLASTLINELEFT) return 'justify_last_left'; if (v === Justification.FULLJUSTIFYLASTLINECENTER) return 'justify_last_center'; if (v === Justification.FULLJUSTIFYLASTLINERIGHT) return 'justify_last_right'; if (v === Justification.FULLJUSTIFY) return 'justify_all'; } if (key === 'singleWordJustification') { if (v === Justification.LEFT) return 'left'; if (v === Justification.CENTER) return 'center'; if (v === Justification.RIGHT) return 'right'; if (v === Justification.FULLJUSTIFYLASTLINELEFT) return 'justify_last_left'; if (v === Justification.FULLJUSTIFYLASTLINECENTER) return 'justify_last_center'; if (v === Justification.FULLJUSTIFYLASTLINERIGHT) return 'justify_last_right'; if (v === Justification.FULLJUSTIFY) return 'justify_all'; } if (key === 'leadingType') return v === AutoLeadingType.TOPTOTOP ? 'top_to_top' : 'bottom_to_bottom'; } catch (_) {} return v; }
  function equality(expected, actual) { if (expected && expected.type) return jsonStringify(expected) === jsonStringify(actual); if (typeof expected === 'number' && typeof actual === 'number') return Math.abs(expected - actual) < 0.001; return String(expected) === String(actual); }
  var characterMap = { font_size:'size', leading:'leading', auto_leading:'autoLeading', tracking:'tracking', kerning_method:'kerningMethod', horizontal_scale:'horizontalScale', vertical_scale:'verticalScale', baseline_shift:'baselineShift', rotation:'rotation', capitalization:'capitalization', baseline_position:'baselinePosition', underline:'underline', strike_through:'strikeThrough', no_break:'noBreak', language:'language', tsume:'Tsume', aki_left:'akiLeft', aki_right:'akiRight', proportional_metrics:'proportionalMetrics', fill:'fillColor', stroke:'strokeColor', stroke_weight:'strokeWeight', overprint_fill:'overprintFill', overprint_stroke:'overprintStroke', ligature:'ligature', discretionary_ligature:'discretionaryLigature', contextual_ligature:'contextualLigature', fractions:'fractions', ordinals:'ordinals', swash:'swash', titling:'titling', connection_forms:'connectionForms', stylistic_alternates:'stylisticAlternates', alternate_glyphs:'alternateGlyphs', figure_style:'figureStyle' };
  var paragraphMap = { paragraph_alignment:'justification', first_line_indent:'firstLineIndent', left_indent:'leftIndent', right_indent:'rightIndent', space_before:'spaceBefore', space_after:'spaceAfter', hyphenation:'hyphenation', hyphenate_capitalized_words:'hyphenateCapitalizedWords', hyphenate_limit:'hyphenateLimit', hyphenation_preference:'hyphenationPreference', hyphenation_zone:'hyphenationZone', maximum_consecutive_hyphens:'maximumConsecutiveHyphens', minimum_before_hyphen:'minimumBeforeHyphen', minimum_after_hyphen:'minimumAfterHyphen', minimum_word_length:'minimumWordLength', single_word_justification:'singleWordJustification', desired_word_spacing:'desiredWordSpacing', minimum_word_spacing:'minimumWordSpacing', maximum_word_spacing:'maximumWordSpacing', desired_letter_spacing:'desiredLetterSpacing', minimum_letter_spacing:'minimumLetterSpacing', maximum_letter_spacing:'maximumLetterSpacing', desired_glyph_scaling:'desiredGlyphScaling', minimum_glyph_scaling:'minimumGlyphScaling', maximum_glyph_scaling:'maximumGlyphScaling', every_line_composer:'everyLineComposer', auto_leading_amount:'autoLeadingAmount', leading_type:'leadingType', bunri_kinshi:'bunriKinshi', kinsoku_order:'kinsokuOrder', kurikaeshi_moji_shori:'kurikaeshiMojiShori', mojikumi:'mojikumi' };
  var otKeys = { ligature:true, discretionary_ligature:true, contextual_ligature:true, fractions:true, ordinals:true, swash:true, titling:true, connection_forms:true, stylistic_alternates:true, alternate_glyphs:true, figure_style:true };
  var versionKeys = { bunri_kinshi:true, kinsoku_order:true, kurikaeshi_moji_shori:true, mojikumi:true, every_line_composer:true };
  function failureCode(key, isCharacter, message) { if (isCharacter && otKeys[key]) return 'FONT_DEPENDENT'; if (versionKeys[key]) return 'VERSION_DEPENDENT'; if (String(message).indexOf('Enumerated value expected') >= 0 || String(message).indexOf('greater than maximum') >= 0) return 'INVALID_VALUE'; return 'NOT_EXPOSED_BY_CLASSIC_DOM'; }
  function apply(attrs, map, values, isCharacter, log) { for (var k in map) if (values && typeof values[k] !== 'undefined') { var prop = map[k], expected = values[k]; try { attrs[prop] = valueFor(prop, expected); var actual = reportValue(attrs, prop); log.verified_properties.push({ property:k, readback:actual, matches: equality(expected, actual) }); if (!equality(expected, actual)) log.failed_properties.push({ property:k, code:'READBACK_MISMATCH', readback:actual }); } catch (e) { log.unsupported_properties.push({ property:k, code:failureCode(k, isCharacter, e.message), message:e.message }); } } }
  // Judge character properties after the existing setters finish, preserving intermediate evidence.
  function verifyFinalCharacterProperties(item, values, log) {
    log.intermediate_character_evidence = { verified_properties:log.verified_properties.slice(0), failed_properties:log.failed_properties.slice(0) };
    for (var key in characterMap) if (typeof values[key] !== 'undefined') {
      var prop=characterMap[key], expected=values[key], actual=reportValue(item.textRange.characterAttributes, prop), matches=equality(expected,actual), mismatches=0;
      for (var ci=0; ci<item.characters.length; ci++) {
        if (!equality(expected,reportValue(item.characters[ci].characterAttributes,prop))) { matches=false; mismatches++; }
      }
      for (var vi=log.verified_properties.length-1; vi>=0; vi--) if (log.verified_properties[vi].property===key) log.verified_properties.splice(vi,1);
      for (var fi=log.failed_properties.length-1; fi>=0; fi--) if (log.failed_properties[fi].property===key && log.failed_properties[fi].code==='READBACK_MISMATCH') log.failed_properties.splice(fi,1);
      log.verified_properties.push({property:key,readback:actual,matches:matches,verification_stage:'FINAL_CHARACTER',characters_checked:item.characters.length,character_mismatches:mismatches});
      if (!matches) log.failed_properties.push({property:key,code:'READBACK_MISMATCH',readback:actual,verification_stage:'FINAL_CHARACTER',character_mismatches:mismatches});
    }
  }
  function applyScriptRule(item, script, rule) {
    var chars = item.characters, indexes = [], states = {}, requestedFont = Boolean(rule.font_name || rule.font_family);
    for (var i = 0; i < chars.length; i++) if (dpmClassifyTextCharacter(chars, i) === script) indexes.push(i);
    var result = { script:script, matched_characters:indexes.length, properties:[], success:true };
    if (!indexes.length) { result.status = 'NO_MATCH'; return result; }
    var resolved = dpmResolveScriptFont(rule, app.textFonts);
    if (requestedFont && !resolved.font) {
      dpmAddScriptOutcome(states, 'font', 'failed', 'FONT_NOT_FOUND');
      result.requested_font = { font_name:rule.font_name || null, font_family:rule.font_family || null, font_style:rule.font_style || null };
      if (resolved.styles.length) result.available_styles = resolved.styles;
    }
    for (var ci = 0; ci < indexes.length; ci++) {
      var index = indexes[ci], attrs = chars[index].characterAttributes;
      if (requestedFont && resolved.font) {
        try {
          attrs.textFont = resolved.font;
          var actualFont = attrs.textFont;
          var fontMatches = (rule.font_name ? actualFont.name === rule.font_name : actualFont.family === rule.font_family && actualFont.style === rule.font_style);
          dpmAddScriptOutcome(states, 'font', fontMatches ? 'applied' : 'failed', fontMatches ? null : 'READBACK_MISMATCH', { font_name:actualFont.name, font_family:actualFont.family, font_style:actualFont.style });
        } catch (fontError) { dpmAddScriptOutcome(states, 'font', 'unsupported', 'FONT_DEPENDENT'); }
      }
      if (typeof rule.leading !== 'undefined' && typeof rule.auto_leading === 'undefined') {
        try { attrs.autoLeading = false; } catch (_) { dpmAddScriptOutcome(states, 'auto_leading', 'unsupported', 'NOT_EXPOSED_BY_CLASSIC_DOM'); }
      }
      for (var key in characterMap) if (typeof rule[key] !== 'undefined') {
        var domKey = characterMap[key];
        try {
          attrs[domKey] = valueFor(domKey, rule[key]);
          var actual = reportValue(attrs, domKey);
          dpmAddScriptOutcome(states, key, equality(rule[key], actual) ? 'applied' : 'failed', 'READBACK_MISMATCH', actual);
        } catch (propertyError) { dpmAddScriptOutcome(states, key, 'unsupported', failureCode(key, true, propertyError.message)); }
      }
      if (typeof rule.kerning !== 'undefined') {
        try { chars[index].kerning = rule.kerning; var actualKerning = chars[index].kerning; dpmAddScriptOutcome(states, 'kerning', equality(rule.kerning, actualKerning) ? 'applied' : 'failed', 'READBACK_MISMATCH', actualKerning); }
        catch (kerningError) { dpmAddScriptOutcome(states, 'kerning', 'unsupported', 'NOT_EXPOSED_BY_CLASSIC_DOM'); }
      }
    }
    return dpmFinalizeScriptProperties(states, result);
  }
  var results=[], failed=[];
  function preflightStoryReadable(story, storyIndex) {
    try {
      // Story is the authoritative text container for document-wide typography.
      // Do not touch story.textFrames here: some valid Illustrator documents expose
      // readable Story text while TextFrame collection wrappers throw Error 45
      // ("Object is invalid"). Probe only the Story/TextRange surfaces we will use.
      var range = story.textRange;
      var charCount = story.characters.length;
      var paragraphCount = story.paragraphs.length;
      var rangeContents = range.contents;
      // Touch representative read-only formatting surfaces before any mutation.
      var charAttrs = range.characterAttributes;
      if (paragraphCount > 0) {
        var paragraphAttrs = story.paragraphs[0].paragraphAttributes;
      }
      return {
        ok:true,
        story_index:storyIndex,
        character_count:charCount,
        paragraph_count:paragraphCount,
        text_length:String(rangeContents || '').length
      };
    } catch (storyReadError) {
      return { ok:false, story_index:storyIndex, reason:'Story text surface is not readable: ' + storyReadError.message };
    }
  }
  function applyTarget(item, uuid, storyIndex, isStory) {
    if (!item) { failed.push({uuid:uuid,story_index:storyIndex,reason:'No object found matching target'}); return; }
    if (!isStory) {
      if (item.typename !== 'TextFrame') { failed.push({uuid:uuid,story_index:storyIndex,reason:'Object is not a TextFrame'}); return; }
      if (item.locked || item.hidden) { failed.push({uuid:uuid,story_index:storyIndex,reason:item.locked?'locked':'hidden'}); return; }
    }
    var log={uuid:uuid, story_index:storyIndex, verified_properties:[], failed_properties:[], unsupported_properties:[]}, c=params.character, p=params.paragraph;
    if (c) { if (c.font_name || c.font_family) { var font=resolveFont(c, item.textRange.characterAttributes.textFont); if (!font) log.unsupported_properties.push({property:'font_family',code:'FONT_DEPENDENT',message:'Requested font family/style is unavailable in this Illustrator installation.'}); else { try { item.textRange.characterAttributes.textFont=font; for (var fc=0; fc<item.characters.length; fc++) item.characters[fc].characterAttributes.textFont=font; var actualFont=item.textRange.characterAttributes.textFont; log.verified_properties.push({property:'font_family',readback:{font_family:actualFont.family,font_style:actualFont.style,font_name:actualFont.name},matches:true}); } catch(e) { log.unsupported_properties.push({property:'font_family',code:'FONT_DEPENDENT',message:e.message}); } } }
      if (typeof c.leading !== 'undefined' && typeof c.auto_leading === 'undefined') { item.textRange.characterAttributes.autoLeading = false; for (var li=0; li<item.characters.length; li++) item.characters[li].characterAttributes.autoLeading = false; log.verified_properties.push({property:'auto_leading',readback:false,matches:true,implicit_for:'leading'}); }
      apply(item.textRange.characterAttributes, characterMap, c, true, log); for (var ci=0; ci<item.characters.length; ci++) apply(item.characters[ci].characterAttributes, characterMap, c, true, {verified_properties:[],failed_properties:[],unsupported_properties:[]});
      if (typeof c.kerning !== 'undefined') { try { for (var ki=0; ki<item.characters.length; ki++) item.characters[ki].kerning=c.kerning; var kr=[]; for (var kj=0; kj<item.characters.length; kj++) kr.push(item.characters[kj].kerning); var ok=true; for (var kk=0; kk<kr.length; kk++) if (String(kr[kk]) !== String(c.kerning)) ok=false; log.verified_properties.push({property:'kerning',readback:kr,matches:ok}); if (!ok) log.failed_properties.push({property:'kerning',code:'READBACK_MISMATCH',readback:kr}); } catch(e) { log.unsupported_properties.push({property:'kerning',code:'NOT_EXPOSED_BY_CLASSIC_DOM',message:e.message}); } }
    }
    if (c) verifyFinalCharacterProperties(item, c, log);
    if (params.script_rules) {
      log.script_rules = {};
      if (params.script_rules.han) log.script_rules.han = applyScriptRule(item, 'han', params.script_rules.han);
      if (params.script_rules.latin) log.script_rules.latin = applyScriptRule(item, 'latin', params.script_rules.latin);
      for (var sr in log.script_rules) if (!log.script_rules[sr].success) log.failed_properties.push({ property:'script_rules.' + sr, code:'PARTIAL_SCRIPT_RULE_FAILURE' });
    }
    if (p) for (var pi=0; pi<item.paragraphs.length; pi++) apply(item.paragraphs[pi].paragraphAttributes, paragraphMap, p, false, log);
    log.success=log.failed_properties.length===0 && log.unsupported_properties.length===0; results.push(log);
  }
  var ids = params.uuids || [], useAllStories = params.all_stories === true;
  if (useAllStories && ids.length) {
    writeResultFile(RESULT_PATH,{error:true,message:'Specify either all_stories=true or uuids, not both.'});
  } else if (useAllStories) {
    var storyPreflight = [], storyPreflightFailed = false;
    for (var spi=0; spi<doc.stories.length; spi++) {
      var probe = preflightStoryReadable(doc.stories[spi], spi);
      storyPreflight.push(probe);
      if (!probe.ok) { storyPreflightFailed = true; failed.push(probe); }
    }
    if (storyPreflightFailed) {
      writeResultFile(RESULT_PATH,{success:false,details:{requested_count:doc.stories.length,updated_count:0,failed_count:failed.length,target_mode:'all_stories',preflight:'FAILED_NO_MUTATION'},results:[],failed_objects:failed,story_preflight:storyPreflight});
    } else {
      for (var si=0; si<doc.stories.length; si++) {
        try { applyTarget(doc.stories[si], null, si, true); }
        catch (storyError) { failed.push({story_index:si,reason:storyError.message}); }
      }
      var allSucceeded = failed.length === 0; for (var ri = 0; ri < results.length; ri++) if (!results[ri].success) allSucceeded = false;
      writeResultFile(RESULT_PATH,{success:allSucceeded,details:{requested_count:doc.stories.length,updated_count:results.length,failed_count:failed.length,target_mode:'all_stories',preflight:'PASS'},results:results,failed_objects:failed,story_preflight:storyPreflight});
    }
  } else if (ids.length) {
    var resolution = pinned ? dpmResolveWriteTargets(doc, ids) : null;
    if (resolution && resolution.code) {
      dpmRejectWriteIdentity(resolution.code, resolution.uuid);
      return;
    }
    for (var i=0; i<ids.length; i++) applyTarget(resolution ? resolution.items[i] : findItemByUUID(ids[i]), ids[i], null, false);
    var allSucceeded2 = failed.length === 0; for (var ri2 = 0; ri2 < results.length; ri2++) if (!results[ri2].success) allSucceeded2 = false;
    writeResultFile(RESULT_PATH,{success:allSucceeded2,details:{requested_count:ids.length,updated_count:results.length,failed_count:failed.length,target_mode:'uuids'},results:results,failed_objects:failed});
  } else {
    writeResultFile(RESULT_PATH,{error:true,message:'Provide uuids or set all_stories=true.'});
  }
} catch(e) { writeResultFile(RESULT_PATH,{error:true,message:'set_typography failed: '+e.message,line:e.line}); }
`;

export function register(server: McpServer): void {
  server.registerTool('get_typography_metrics', {
    title: 'Get Typography Metrics',
    description: 'Read typography in one background JSX execution. Pass uuids for explicit TextFrame targets. For document-wide typography verification, use all_stories=true to read Story text directly without depending on doc.textFrames wrappers or PageItem UUIDs. Do not combine target modes. Compatible with the official GetTypographyMetrics response shape for typography fields. Classic DOM cannot read font embedding permissions, so is_font_embeddable is null with NOT_EXPOSED_BY_CLASSIC_DOM rather than guessed.',
    inputSchema: { uuids: uuids.optional(), all_stories: allStories,
      fields: z.array(z.enum(typographyReadFields)).min(1).optional().describe('Optional typography field projection. Omit for the full read. Field states accompany the requested fields.'),
    }, annotations: READ_ANNOTATIONS,
  }, async (params) => executeToolJsx(typographyMetricsJsx, params));
  server.registerTool('set_typography', {
    title: 'Set Typography',
    description: 'Set explicitly supplied character and paragraph formatting in one background JSX execution. This is the direct tool for ordinary natural-language requests that change fonts, paragraph alignment, or text color across the current/open Illustrator document; for those document-wide requests call this tool with all_stories=true without first inspecting the Illustrator UI, selecting objects, navigating menus, or discovering TextFrame UUIDs. Pass uuids only for explicit TextFrame targets. For document-wide typography, use all_stories=true so the write operates through Story text directly and does not depend on doc.textFrames wrappers or PageItem UUIDs. Before any Story mutation, the Story/TextRange surfaces used by this tool are read-checked in a no-mutation preflight. Story mode intentionally does not dereference story.textFrames because valid documents can expose readable Story text while TextFrame wrappers throw Error 45. Lock/hidden/editable state is not exposed on Story/TextRange; Illustrator write rejection is reported if a Story is not writable. Do not combine target modes. `character` applies target-wide first; optional `script_rules.han` and `.latin` then override only matching Han/Latin characters. CJK/full-width punctuation defaults to Han; ASCII digits and punctuation default to Latin; spaces, tabs, CR/LF, and unclassified characters are left unchanged by script rules. Paragraph formatting remains target-wide. Specify a script font by exact `font_name` or exact `font_family` plus `font_style`; missing fonts do not fall back and are reported per rule/property.',
    inputSchema: { uuids: uuids.optional(), all_stories: allStories, character: characterSchema.optional(), script_rules: scriptRulesSchema.optional(), paragraph: paragraphSchema.optional(), object_references: objectReferencesSchema, document_target: documentWriteTargetSchema.optional().describe(
      'Optional active-document constraint for all_stories or explicit UUID writes that do not invoke Smart Text automatic layout. UUIDs are interpreted within the selected document.',
    ) }, annotations: WRITE_ANNOTATIONS,
  }, async (params) => {
    // Story-wide writes intentionally have no stable TextFrame UUID set, so
    // their established Story-only safety contract remains isolated from B2.
    if (params.all_stories === true || !params.uuids?.length) return executeToolJsx(writeJsx, params);
    const mutations = mutationsForTypography(params.uuids, params.character, params.paragraph, params.script_rules);
    if (currentDocumentBinding() && mutations.some(mutation => mutation.layoutAffecting)) {
      throw new Error(SMART_TEXT_BINDING_UNSUPPORTED);
    }
    requireBoundObjectReferences(params.uuids, params.object_references);
    return (await executeSmartTextMutation({
      mutations,
      executeMutation: () => executeToolJsx(writeJsx, params, { timeoutMs: SMART_TEXT_OPERATION_TIMEOUT_MS }),
      mutationSucceeded: formattedMutationSucceeded,
      failure: (reason, status) => formatToolResult({ success: false, error: true, message: `set_typography smart auto flow ${status}: ${reason}` }),
      adapter: createSmartTextAutoFlowIllustratorAdapter(),
    })).result;
  });
}
