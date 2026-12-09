/** Classic DOM reads shared by the typography, detail, and list handlers. ES3 compatible. */
export const TYPOGRAPHY_READ_JSX = `
function dpmReadValue(object, key) {
  try { return object == null ? undefined : object[key]; } catch (_) { return undefined; }
}
function dpmNumber(value) {
  return typeof value === 'number' && isFinite(value) ? value : undefined;
}
function dpmBoolean(value) {
  return typeof value === 'boolean' ? value : undefined;
}
function dpmString(value) {
  return typeof value === 'string' ? value : undefined;
}
function dpmEnum(value, group, keys) {
  if (value == null || !group) return undefined;
  for (var i=0; i<keys.length; i++) {
    var constant=group[keys[i][0]];
    if (constant != null && value === constant) return keys[i][1];
  }
  return undefined;
}
function dpmCaps(value) {
  return dpmEnum(value,typeof FontCapsOption==='undefined'?null:FontCapsOption,
    [['NORMALCAPS','normal'],['ALLCAPS','all_caps'],['SMALLCAPS','small_caps'],['ALLSMALLCAPS','all_small_caps']]);
}
function dpmKern(value) {
  return dpmEnum(value,typeof AutoKernType==='undefined'?null:AutoKernType,
    [['AUTO','auto'],['OPTICAL','optical'],['METRICSROMANONLY','metrics'],['NOAUTOKERN','none']]);
}
function dpmJustify(value) {
  return dpmEnum(value,typeof Justification==='undefined'?null:Justification,
    [['LEFT','left'],['CENTER','center'],['RIGHT','right'],['FULLJUSTIFYLASTLINELEFT','justify_last_left'],
      ['FULLJUSTIFYLASTLINECENTER','justify_last_center'],['FULLJUSTIFYLASTLINERIGHT','justify_last_right'],['FULLJUSTIFY','justify_all']]);
}
function dpmLeadingType(value) {
  return dpmEnum(value,typeof AutoLeadingType==='undefined'?null:AutoLeadingType,
    [['BOTTOMTOBOTTOM','bottom_to_bottom'],['TOPTOTOP','top_to_top']]);
}
function dpmColor(value) {
  if (value == null) return undefined;
  try {
    var color=colorToObject(value);
    return color.type === 'unknown' ? undefined : color;
  } catch (_) { return undefined; }
}
function dpmTypographyFields(attributes, fields) {
  var result={};
  for (var i=0; i<fields.length; i++) {
    var field=fields[i], value=dpmReadValue(attributes,field[1]);
    result[field[0]]=field[2](value);
  }
  return result;
}
function dpmCoverage() {
  return { observed:0, value:undefined, differs:false };
}
function dpmObserveField(entry, value) {
  if (value == null) return;
  if (!entry.observed) entry.value=value;
  else if (entry.value !== value) entry.differs=true;
  entry.observed++;
}
function dpmFieldStatus(entry, total) {
  if (!entry.observed) return 'UNAVAILABLE';
  if (entry.observed < total) return 'PARTIAL';
  if (entry.differs) return 'MIXED';
  return 'UNIFORM';
}
function dpmTypographyDiagnostics() {
  return {character_accesses:0,font_reference_reads:0,font_lookups:0,font_catalog_visits:0};
}
function dpmFontReader(stats) {
  var fontsByName={}, installed=null, complete=false;
  function isMissing(name) {
    var fonts=dpmReadValue(app,'textFonts');
    if (!fonts) return undefined;
    stats.font_lookups++;
    try {
      if (fonts.getByName(name).name === name) return false;
    } catch (_) {}
    if (installed === null) {
      installed={};
      var count=dpmNumber(dpmReadValue(fonts,'length'));
      complete=count !== undefined;
      for (var i=0; i<count; i++) {
        stats.font_catalog_visits++;
        var candidate=dpmString(dpmReadValue(dpmReadValue(fonts,i),'name'));
        if (candidate) installed['$'+candidate]=true;
        else complete=false;
      }
    }
    if (installed['$'+name]) return false;
    if (complete) return true;
    return undefined;
  }
  return function(attributes, checkAvailability) {
    if (!attributes) return null;
    stats.font_reference_reads++;
    var font=dpmReadValue(attributes,'textFont');
    if (!font) return null;
    var name=dpmString(dpmReadValue(font,'name')), key='$'+name;
    if (name && fontsByName[key]) return fontsByName[key];
    var family=dpmString(dpmReadValue(font,'family')), style=dpmString(dpmReadValue(font,'style'));
    var result={font_name:name, font_family:family, font_style:style,
      is_font_missing:checkAvailability && name ? isMissing(name) : undefined};
    if (name && family && style) fontsByName[key]=result;
    return result;
  };
}
function dpmOverflow(target) {
  var direct=dpmBoolean(dpmReadValue(target,'overflows'));
  if (direct !== undefined) return {value:direct,source:'dom_overflows'};
  var unavailable={value:undefined,source:null};
  if (dpmReadValue(target,'typename') !== 'TextFrame' || typeof TextType === 'undefined') return unavailable;
  var kind=dpmReadValue(target,'kind');
  if (kind !== TextType.AREATEXT && kind !== TextType.PATHTEXT) return unavailable;
  // In a threaded frame, an uncomposed suffix can legitimately flow to the next frame.
  var story=dpmReadValue(target,'story');
  if (dpmReadValue(dpmReadValue(story,'textFrames'),'length') !== 1) return unavailable;
  var range=dpmReadValue(target,'textRange');
  var start=dpmNumber(dpmReadValue(range,'start')), end=dpmNumber(dpmReadValue(range,'end'));
  var length=dpmNumber(dpmReadValue(range,'length'));
  if (start !== 0 || length <= 0 || length !== end-start) return unavailable;
  var lines=dpmReadValue(target,'lines'), count=dpmNumber(dpmReadValue(lines,'length'));
  if (!count) return unavailable;
  var firstStart=dpmNumber(dpmReadValue(dpmReadValue(lines,0),'start'));
  var lastEnd=dpmNumber(dpmReadValue(dpmReadValue(lines,count-1),'end'));
  if (firstStart !== start || lastEnd === undefined || lastEnd <= start || lastEnd > end) return unavailable;
  if (lastEnd === end) return {value:false,source:'composed_line_range'};
  var contents=dpmString(dpmReadValue(range,'contents'));
  // Only confirm an omitted suffix when the ranges align and it contains unambiguous content.
  if (contents && contents.length === length && /[A-Za-z0-9\u3400-\u9fff]/.test(contents.substring(lastEnd-start))) {
    return {value:true,source:'composed_line_range'};
  }
  return unavailable;
}
function dpmReadCharacter(characters,index,stats) {
  stats.character_accesses++;
  return dpmReadValue(characters,index);
}
`;

export const typographyReadFields = [
  'text_length', 'text_content', 'font_runs', 'script_runs',
  'font_name', 'font_family', 'font_style', 'is_font_missing', 'is_font_embeddable',
  'font_caps', 'font_size', 'tracking', 'kerning', 'leading', 'auto_leading',
  'baseline_shift', 'horizontal_scale', 'vertical_scale', 'rotation',
  'paragraph_alignment', 'leading_type', 'space_before', 'space_after', 'auto_leading_amount',
  'has_text_overflow',
] as const;
