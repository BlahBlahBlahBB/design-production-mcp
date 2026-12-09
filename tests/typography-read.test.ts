import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { typographyMetricsJsx } from '../src/illustrator/core/ie3jp/tools/typography-core.js';
import { textFrameDetailJsx } from '../src/illustrator/core/ie3jp/tools/read/get-text-frame-detail.js';
import { listTextFramesJsx } from '../src/illustrator/core/ie3jp/tools/read/list-text-frames.js';

const common = readFileSync(new URL('../src/illustrator/core/ie3jp/jsx/helpers/common.jsx', import.meta.url), 'utf8');
const legacy = '12345678-1234-1234-1234-123456789abc';

const illustratorFixture = String.raw`
var FontCapsOption={NORMALCAPS:1,ALLCAPS:2}, AutoKernType={AUTO:1,OPTICAL:2}, Justification={LEFT:1,CENTER:2};
var AutoLeadingType={BOTTOMTOBOTTOM:1,TOPTOTOP:2}, TextType={POINTTEXT:1,AREATEXT:2,PATHTEXT:3};
var font={name:"Helvetica",family:"Helvetica",style:"Regular"};
var han={name:"SyntheticHan",family:"Synthetic",style:"Regular"};
var fonts=[font,han];
var hostFontLookups=0, storyFrameReads=0, hostCharacterAccesses=0, writes=0;
fonts.getByName=function(name) {
  hostFontLookups++;
  for (var i=0;i<fonts.length;i++) if (fonts[i].name===name) return fonts[i];
  throw Error("font not found");
};
function noWrite(object, key, read) {
  Object.defineProperty(object,key,{get:read,set:function(){ writes++; throw Error("read attempted mutation"); }});
}
function frame(name,id,note,settings) {
  var f={name:name,typename:"TextFrame",kind:settings.kind || TextType.AREATEXT,zOrderPosition:1};
  var text=settings.text===undefined?"ABCD":settings.text, active=-1;
  var glyphs=text.split(""), attrsList=[], chars=[];
  for (var i=0;i<glyphs.length;i++) (function(index){
    var spec=(settings.attributes||[])[index] || {};
    var attributes={};
    var values={
      size:24,tracking:80,leading:32,autoLeading:false,kerningMethod:2,
      capitalization:1,baselineShift:2,horizontalScale:94,verticalScale:108,rotation:3,
      fillColor:{typename:"RGBColor",red:20,green:30,blue:40},
      textFont:glyphs[index]==="中"?han:font
    };
    Object.assign(values,spec);
    for (var key in values) (function(name){
      noWrite(attributes,name,function(){
        if (active!==index || values[name]==="throw") throw Error("expired or inaccessible attribute");
        return values[name];
      });
    })(key);
    attrsList.push(attributes);
    var ch={contents:glyphs[index],kerning:index===0?-20:undefined};
    noWrite(ch,"characterAttributes",function() {
      if (settings.missingCharacter===index) throw Error("wrapper unavailable");
      return attrsList[index];
    });
    Object.defineProperty(chars,index,{get:function(){hostCharacterAccesses++; active=index; return ch;}});
  })(i);
  var paragraph={contents:text,paragraphAttributes:{justification:1,leadingType:1,spaceBefore:3,spaceAfter:7}};
  var paragraphs=[paragraph];
  if (settings.paragraphFailure) {
    paragraphs.length=2;
    Object.defineProperty(paragraphs,1,{get:function(){throw Error("no such paragraph");}});
  }
  f.characters=chars;
  f.paragraphs=paragraphs;
  f.textRange={contents:text,start:0,end:text.length,length:text.length,characterAttributes:{size:22},paragraphAttributes:paragraph.paragraphAttributes};
  f.lines=text.length?[{start:0,end:settings.visibleEnd===undefined?text.length:settings.visibleEnd}]:[];
  f.story={textFrames:settings.threaded?[f,{}]:[f]};
  noWrite(f,"uuid",function(){ return id; });
  noWrite(f,"note",function(){ return note; });
  noWrite(f,"contents",function(){ return text; });
  noWrite(f,"geometricBounds",function(){ return [15,80,40,50]; });
  noWrite(f,"selected",function(){ return false; });
  return f;
}
var base=frame("native","n","original native note",input.settings||{});
var old=frame("legacy",undefined,input.legacy,{});
var missing=frame("missing",undefined,"non-DPM note",{});
var frames=[base,old,missing];
if (input.distinct) frames.push(frame("extra","n2","",{text:"中A"}));
var story={typename:"Story",textRange:base.textRange,characters:base.characters,paragraphs:base.paragraphs};
Object.defineProperty(story,"textFrames",{get:function(){storyFrameReads++;throw Error("Story wrappers inaccessible");}});
var board=[{artboardRect:[0,100,100,0]}];
board.getActiveArtboardIndex=function(){return 0;};
board.setActiveArtboardIndex=function(){writes++;throw Error("activation");};
var doc={pageItems:frames,textFrames:frames,stories:[story],artboards:board,layers:[],
  getPageItemFromUuid:function(uuid){for(var i=0;i<frames.length;i++)if(frames[i].uuid===uuid)return frames[i];},
  save:function(){writes++;throw Error("save");}};
noWrite(doc,"selection",function(){return [];});
var app={version:"30.8.1",documents:[doc],textFonts:fonts};
noWrite(app,"activeDocument",function(){return doc;});
function readParamsFile(){return input.params;}
function writeResultFile(path,value){ output=jsonStringify(value); }
var RESULT_PATH="result",PARAMS_PATH="params";
`;

function simulate(jsx: string, params: object, settings: object = {}, distinct = false) {
  const data = JSON.stringify({ params, settings, legacy, distinct });
  const input = `var input=JSON.parse(${JSON.stringify(data)}),output;\n`;
  const output = runInNewContext(common + '\n' + input + illustratorFixture + '\n' + jsx +
    '\njsonStringify({ result:JSON.parse(output), writes:writes, storyFrameReads:storyFrameReads, hostFontLookups:hostFontLookups, hostCharacterAccesses:hostCharacterAccesses });',
  {}, { timeout: 1_500 });
  const observed = JSON.parse(output);
  assert.equal(observed.writes, 0);
  assert.equal(observed.result.error, undefined, observed.result.message);
  return observed;
}

test('snapshots volatile character attributes while their native wrappers are current', () => {
  const { result, hostCharacterAccesses, hostFontLookups } = simulate(typographyMetricsJsx, { uuids: ['n'] });
  const p = result.typography_metrics[0].properties;
  assert.equal(p.font_size, 24);
  assert.equal(p.tracking, 80);
  assert.equal(p.leading, 32);
  assert.equal(p.auto_leading, false);
  assert.equal(p.kerning, 'optical');
  assert.equal(p.rotation, 3);
  assert.equal(p.field_status.font_size, 'UNIFORM');
  assert.equal(p.field_status.font_caps, 'UNIFORM');
  assert.equal(p.mixed_fields, undefined);
  assert.deepEqual(result.read_stats, {
    character_accesses: 4, font_reference_reads: 4, font_lookups: 1, font_catalog_visits: 0,
  });
  assert.equal(hostCharacterAccesses, 4);
  assert.equal(hostFontLookups, 1);
});

test('does not treat inaccessible values as mixed or complete, and retains proven variation', () => {
  const { result } = simulate(typographyMetricsJsx, { uuids: ['n'], fields: ['font_size','leading','tracking'] }, {
    attributes: [
      { size: 20, tracking: null, leading: null },
      { size: 28, tracking: null, leading: 31 },
      { size: 'throw', tracking: null, leading: 31 },
      { size: 20, tracking: null, leading: 31 },
    ],
  });
  const p = result.typography_metrics[0].properties;
  assert.deepEqual(p.field_status, { font_size: 'PARTIAL', tracking: 'UNAVAILABLE', leading: 'PARTIAL' });
  assert.deepEqual(p.mixed_fields, ['font_size']);
  assert.deepEqual(p.field_coverage.font_size, { observed: 3, total: 4 });
  assert.equal(p.font_size, null);
  assert.equal(p.leading, null);
  assert.equal(result.read_stats.font_reference_reads, 0);
});

test('reads real mixed formats independently of font changes and groups only script/font runs', () => {
  const { result, hostFontLookups } = simulate(typographyMetricsJsx, { uuids: ['n','n2'] }, {
    text: 'AB中C', attributes: [{ size: 18 }, { size: 32 }],
  }, true);
  const p = result.typography_metrics[0].properties;
  assert.equal(p.field_status.font_size, 'MIXED');
  assert.equal(p.field_status.font_family, 'MIXED');
  assert.equal(p.field_status.font_style, 'UNIFORM');
  assert.equal(p.font_runs.length, 2);
  assert.deepEqual(p.script_runs.map((row: {script: string; start: number; end: number}) => [row.script,row.start,row.end]),
    [['latin',0,2],['han',2,3],['latin',3,4]]);
  assert.equal(p.collection_status.script_runs, 'COMPLETE');
  assert.equal(hostFontLookups, 2);
  assert.equal(simulate(typographyMetricsJsx, { uuids: ['n'] }).hostFontLookups, 1);
});

test('keeps whole Story contents and identifies both sparse character and paragraph coverage', () => {
  const observed = simulate(typographyMetricsJsx, { all_stories:true }, { missingCharacter:2, paragraphFailure:true });
  const p = observed.result.typography_metrics[0].properties;
  assert.equal(observed.storyFrameReads,0);
  assert.equal(p.text_content,'ABCD');
  assert.equal(p.character_metrics_partial,true);
  assert.deepEqual(p.field_coverage.font_size,{ observed:3,total:4 });
  assert.equal(p.character_read_failures[0].character_index,2);
  assert.equal(p.field_status.space_before,'PARTIAL');
  assert.equal(p.paragraph_read_failures[0].paragraph_index,1);
  assert.equal(p.collection_status.script_runs,'PARTIAL');
  assert.equal(p.has_text_overflow,null);
});

test('reports an empty frame insertion context without pretending it contains characters', () => {
  const { result } = simulate(typographyMetricsJsx, { uuids:['n'] }, { text:'', paragraphFailure:true });
  const p = result.typography_metrics[0].properties;
  assert.equal(p.character_scope,'insertion');
  assert.equal(p.character_count,0);
  assert.equal(p.font_size,22);
  assert.equal(p.field_status.font_size,'UNIFORM');
  assert.equal(p.field_status.tracking,'UNAVAILABLE');
  assert.deepEqual(p.font_runs,[]);
  assert.equal(result.read_stats.character_accesses,0);
});

test('derives overflow only from verified standalone composed range coverage', () => {
  const fields = ['has_text_overflow','text_length'];
  for (const [settings, expected] of [
    [{visibleEnd:2},true],[{},false],[{visibleEnd:2,threaded:true},null],
    [{visibleEnd:2,text:'AB  '},null],[{kind:1,visibleEnd:2},null],
  ] as const) {
    const { result } = simulate(typographyMetricsJsx,{ uuids:['n'],fields },settings);
    const p = result.typography_metrics[0].properties;
    assert.equal(p.has_text_overflow,expected);
    assert.equal(p.overflow_source,expected === null ? null : 'composed_line_range');
    assert.equal(result.read_stats.character_accesses,0);
    assert.equal(result.read_stats.font_reference_reads,0);
  }
});

test('detail preserves manual kerning and distinct formatting without a second character pass', () => {
  const observed = simulate(textFrameDetailJsx,{ uuid:'n',coordinate_system:'document' },
    {attributes:[{size:24},{size:30},{size:'throw'},{size:24}],paragraphFailure:true});
  assert.deepEqual(observed.result.characterRuns.map((run: {fontSize: number}) => run.fontSize),[24,30,null,24]);
  assert.equal(observed.result.characterRuns[2].field_status.fontSize,'UNAVAILABLE');
  assert.deepEqual(observed.result.kerningPairs,[{index:0,left:'A',right:'B',value:-20}]);
  assert.equal(observed.result.paragraphAttributes[0].leadingType,'bottom_to_bottom');
  assert.equal(observed.result.paragraphAttributes[1].field_status.justification,'UNAVAILABLE');
  assert.equal(observed.hostCharacterAccesses,4);
});

test('uses pure native and legacy lookup in both text readers and reports missing list identity', () => {
  const metrics = simulate(typographyMetricsJsx,{uuids:['n',legacy,'does-not-exist']}).result;
  assert.equal(metrics.typography_metrics[0].identity_status,'NATIVE');
  assert.equal(metrics.typography_metrics[1].identity_status,'LEGACY');
  assert.equal(metrics.failed_objects.length,1);
  const detail = simulate(textFrameDetailJsx,{uuid:legacy,coordinate_system:'document'}).result;
  assert.equal(detail.identity_status,'LEGACY');
  const list = simulate(listTextFramesJsx,{coordinate_system:'document',contents_only:true}).result;
  assert.deepEqual(list.textFrames.map((row: {uuid: string; identity_status: string})=>[row.uuid,row.identity_status]),
    [['n','NATIVE'],[legacy,'LEGACY'],[null,'UNAVAILABLE']]);
  assert.equal(list.read_stats.character_accesses,0);
  const summary = simulate(listTextFramesJsx,{coordinate_system:'document'},{attributes:[{size:24},{size:28}]}).result;
  assert.equal(summary.textFrames[0].fontSize,24);
  assert.equal(summary.textFrames[0].font_summary_scope,'first_character');
});
