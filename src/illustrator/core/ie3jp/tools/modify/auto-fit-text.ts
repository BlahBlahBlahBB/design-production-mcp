import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { EXPLICIT_BOUNDS_JSX } from '../geometry.js';
import { executeToolJsx } from '../tool-executor.js';
import { WRITE_ANNOTATIONS } from './shared.js';

/** Area-text-only, single-frame font-size fitting.  It intentionally does not
 * share set_typography's broader batch/property surface. */
export const autoFitTextSchema = z.object({
  target_uuid: z.string().min(1).describe('UUID of one editable, visible AreaText frame.'),
  min_font_size: z.number().finite().positive().describe('Smallest permitted font size in points.'),
  max_font_size: z.number().finite().positive().describe('Largest permitted font size in points.'),
}).strict().refine(
  (value) => value.max_font_size >= value.min_font_size,
  { message: 'max_font_size must be greater than or equal to min_font_size.', path: ['max_font_size'] },
);

const jsxCode = `
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  var params = readParamsFile(PARAMS_PATH);
  var SIZE_PRECISION_PT = 0.1;
  var SIZE_TOLERANCE_PT = 0.01;
  var MAX_SOLVER_ITERATIONS = 16;
  var startedAt = new Date().getTime(), preflightStartedAt = startedAt;
  var installedFontIndex = null;
  ${EXPLICIT_BOUNDS_JSX}

  function elapsedSince(started) { return new Date().getTime() - started; }
  function closeEnough(first, second) { return Math.abs(first - second) <= SIZE_TOLERANCE_PT; }
  function failure(code, message, state, extra) {
    var result = { success:false, target_uuid:params.target_uuid, code:code, message:message, state:state };
    if (extra) for (var key in extra) if (extra.hasOwnProperty(key)) result[key] = extra[key];
    if (!result.timing) result.timing = { elapsed_ms:elapsedSince(startedAt), preflight_ms:elapsedSince(preflightStartedAt) };
    writeResultFile(RESULT_PATH, result);
  }
  function readContents(tf) {
    var contents = tf.contents;
    if (typeof contents !== "string" || contents.length === 0) throw new Error("Text frame contents are empty or unreadable");
    return contents;
  }
  function readAreaTextFitState(tf) {
    // Classic Illustrator does not expose InDesign's TextFrame.overflows.
    // For AreaText, the lines collection enumerates only text laid out in the frame.  Its
    // final visible TextRange therefore ends before the full frame TextRange
    // when hidden overset text remains.
    var complete = tf.textRange;
    var completeContents = complete ? complete.contents : null;
    var completeStart = complete ? complete.start : null;
    var completeEnd = complete ? complete.end : null;
    var lines = tf.lines;
    if (typeof completeContents !== "string" || typeof completeStart !== "number" || typeof completeEnd !== "number" || !lines || typeof lines.length !== "number") {
      throw new Error("AreaText visible-line fit state is unreadable");
    }
    if (completeContents.length === 0) throw new Error("Text frame contents are empty or unreadable");
    if (!isFinite(completeStart) || !isFinite(completeEnd) || completeEnd <= completeStart ||
        completeContents !== readContents(tf) || lines.length < 0 || Math.floor(lines.length) !== lines.length)
      throw new Error("AreaText range or line count is inconsistent");
    if (lines.length === 0) {
      return {
        readable:true,
        overset:true,
        method:"visible_lines_text_range_end",
        visible_line_count:0,
        complete_range_start:completeStart,
        complete_range_end:completeEnd,
        last_visible_line_end:null,
        ignored_terminal_return:false
      };
    }
    var lastLine = lines[lines.length - 1];
    var lastVisibleEnd = lastLine ? lastLine.end : null;
    if (typeof lastVisibleEnd !== "number" || !isFinite(lastVisibleEnd) || lastVisibleEnd < completeStart || lastVisibleEnd > completeEnd) throw new Error("Last visible AreaText line endpoint is unreadable");

    // Illustrator may represent a terminal paragraph return as one position
    // after the last visible glyph even when that return is not its own line.
    // Normalize exactly that terminal control-character case; do not use a
    // character-count heuristic for the primary overset decision.
    var ignoredTerminalReturn = completeContents.charAt(completeContents.length - 1) === "\\r" && lastVisibleEnd === completeEnd - 1;
    var reachesCompleteRange = lastVisibleEnd === completeEnd || ignoredTerminalReturn;
    return {
      readable:true,
      overset:!reachesCompleteRange,
      method:"visible_lines_text_range_end",
      visible_line_count:lines.length,
      complete_range_start:completeStart,
      complete_range_end:completeEnd,
      last_visible_line_end:lastVisibleEnd,
      ignored_terminal_return:ignoredTerminalReturn
    };
  }
  function isInstalledFont(fontName) {
    if (!installedFontIndex) {
      installedFontIndex = {};
      for (var fi = 0; fi < app.textFonts.length; fi++) installedFontIndex["@" + app.textFonts[fi].name] = true;
    }
    return installedFontIndex["@" + fontName] === true;
  }
  function readUniformFontState(tf) {
    var chars = tf.characters, size = null;
    if (!chars || chars.length < 1) throw new Error("Text characters are unavailable");
    for (var ci = 0; ci < chars.length; ci++) {
      var attrs = chars[ci].characterAttributes;
      if (!attrs) throw new Error("Character attributes are unreadable at index " + ci);
      var currentSize = attrs.size;
      if (typeof currentSize !== "number" || !isFinite(currentSize) || currentSize <= 0) throw new Error("Font size is unreadable at index " + ci);
      var font = attrs.textFont;
      if (!font || !font.name) throw new Error("Font state is unreadable at index " + ci);
      if (!isInstalledFont(font.name)) throw new Error("Font is missing at index " + ci);
      if (size === null) size = currentSize;
      else if (!closeEnough(size, currentSize)) throw new Error("Font size is mixed across the text frame");
    }
    return { size:size, character_count:chars.length };
  }
  // Keep only primitive snapshots across document switches and reflow.
  var characterKeys = "leading autoLeading tracking horizontalScale verticalScale baselineShift rotation underline strikeThrough noBreak language Tsume akiLeft akiRight proportionalMetrics overprintFill overprintStroke ligature discretionaryLigature contextualLigature fractions ordinals swash titling connectionForms stylisticAlternates alternateGlyphs figureStyle strokeWeight capitalization baselinePosition kerningMethod".split(" ");
  var paragraphKeys = "justification singleWordJustification firstLineIndent leftIndent rightIndent spaceBefore spaceAfter hyphenation hyphenateCapitalizedWords hyphenateLimit hyphenationPreference hyphenationZone maximumConsecutiveHyphens minimumBeforeHyphen minimumAfterHyphen minimumWordLength desiredWordSpacing minimumWordSpacing maximumWordSpacing desiredLetterSpacing minimumLetterSpacing maximumLetterSpacing desiredGlyphScaling minimumGlyphScaling maximumGlyphScaling everyLineComposer autoLeadingAmount leadingType bunriKinshi kinsokuOrder kurikaeshiMojiShori mojikumi".split(" ");
  // Illustrator 31 exposes these as host enums whose valueOf returns an object.
  var enumFamilies = {
    orientation:"TextOrientation", pointType:"PointType", language:"LanguageType",
    alternateGlyphs:"AlternateGlyphsForm", figureStyle:"FigureStyleType",
    capitalization:"FontCapsOption", baselinePosition:"FontBaselineOption",
    kerningMethod:"AutoKernType", justification:"Justification",
    singleWordJustification:"Justification", leadingType:"AutoLeadingType",
    kinsokuOrder:"KinsokuOrderEnum"
  };
  function layoutValue(object, key, path) {
    var value;
    try { value = object[key]; }
    catch (error) {
      var message = String(error.message);
      if (key === "kerning" && message === "There is no manual kerning amount set at this location")
        return { state:"NO_MANUAL_KERNING" };
      if (key === "mojikumi" && message === "the requested attribute is undefined for the text range")
        return { state:"UNDEFINED_FOR_PARAGRAPH" };
      throw new Error(path + "." + key + ": " + message);
    }
    if (value === undefined && (key === "hyphenateLimit" || key === "minimumWordLength"))
      return { state:"UNDEFINED_PROPERTY" };
    var family = enumFamilies[key];
    if (family && value && typeof value === "object") {
      var parts = String(value).split(".");
      if (parts.length === 2 && parts[0] === family && /^[A-Z][A-Z0-9_]*$/.test(parts[1]))
        return { enumType:family, member:parts[1] };
    }
    if (typeof value === "number" && isFinite(value)) return value;
    if (!family && key !== "kerning" && (typeof value === "boolean" || typeof value === "string")) return value;
    throw new Error("Unsupported layout value at " + path + "." + key + " (" + typeof value + ")");
  }
  function properties(object, keys, path) {
    if (!object) throw new Error("Layout attributes are unavailable at " + path);
    var values = {};
    for (var i = 0; i < keys.length; i++) values[keys[i]] = layoutValue(object, keys[i], path);
    return values;
  }
  // Compare native channels before serialization: jsonStringify maps NaN
  // and missing values to null, which must never prove paint equivalence.
  function channel(value) {
    if (typeof value !== "number" || !isFinite(value)) throw new Error("Unreadable paint channel");
    return value;
  }
  function processPaint(c) {
    switch (c.typename) {
      case "RGBColor": return ["rgb", channel(c.red), channel(c.green), channel(c.blue)];
      case "CMYKColor": return ["cmyk", channel(c.cyan), channel(c.magenta), channel(c.yellow), channel(c.black)];
      case "GrayColor": return ["gray", channel(c.gray)];
      case "LabColor": return ["lab", channel(c.l), channel(c.a), channel(c.b)];
    }
    throw new Error("Unsupported text paint for independent measurement");
  }
  function paint(c) {
    if (c.typename === "NoColor") return ["none"];
    if (c.typename !== "SpotColor") return processPaint(c);
    var spot = c.spot, name = spot.name, model = String(spot.colorType), kind = String(spot.spotKind);
    var counts = { "SpotColorKind.SPOTRGB":3, "SpotColorKind.SPOTCMYK":4, "SpotColorKind.SPOTLAB":3 };
    if (typeof name !== "string" || !name || !/^ColorModel[.](PROCESS|SPOT|REGISTRATION)$/.test(model)
        || !counts.hasOwnProperty(kind)) throw new Error("Unverified spot definition");
    var raw = spot.getInternalColor(), values = [];
    if (!raw || raw.length !== counts[kind]) throw new Error("Unreadable spot channels");
    for (var i = 0; i < raw.length; i++) values.push(channel(raw[i]));
    return ["spot", name, model, kind, values, processPaint(spot.color), channel(c.tint)];
  }
  function styleNames(styles) {
    if (!styles || typeof styles.length !== "number") throw new Error("Applied styles are unreadable");
    var names = [];
    for (var i = 0; i < styles.length; i++) {
      if (typeof styles[i].name !== "string") throw new Error("Applied style name is unreadable");
      names.push(styles[i].name);
    }
    return names;
  }
  function overrides(raw, size) {
    if (typeof raw !== "string") throw new Error("Local overrides are unreadable");
    var parsed = jsonParse(raw);
    if (!parsed || typeof parsed !== "object" || parsed instanceof Array)
      throw new Error("Unsupported local override representation");
    var withoutSize = {};
    for (var key in parsed) if (parsed.hasOwnProperty(key) &&
      !((key === "size" || key === "fontSize") && typeof parsed[key] === "number" && closeEnough(parsed[key], size))) {
      withoutSize[key] = parsed[key];
    }
    return { exact:raw, without_size:jsonStringify(withoutSize) };
  }
  // Illustrator 31 returned the UTF-8 bytes of 新建字符样式 as individual
  // code units on the first size override. Preserve authored names and raw snapshots.
  var generatedStyleName = String.fromCharCode(230,150,176,229,187,186,229,173,151,231,172,166,230,160,183,229,188,143);
  function sameFormattingAfterResize(before, after) {
    if (before.format !== after.format) return false;
    if (before.normalized === after.normalized) return true;
    if (before.size === after.size) return false;
    var oldRaw = jsonParse(before.overrides), newRaw = jsonParse(after.overrides);
    var oldValues = jsonParse(before.normalized), newValues = jsonParse(after.normalized);
    if (oldRaw.length !== newRaw.length) return false;
    for (var i = 0; i < oldRaw.length; i++) {
      if (oldValues[i] === newValues[i]) continue;
      var next = jsonParse(newRaw[i]);
      if (oldRaw[i] !== "{}" || typeof next.size !== "number" || !closeEnough(next.size, after.size) ||
          next.styleName !== generatedStyleName || newValues[i] !== jsonStringify({styleName:generatedStyleName}))
        return false;
    }
    return true;
  }
  function points(path) {
    if (!path || !path.pathPoints || !path.closed || path.pathPoints.length < 3)
      throw new Error("Unsupported text path");
    var result = [], origin = path.pathPoints[0].anchor;
    function relative(point) {
      if (!point || !isFinite(point[0]) || !isFinite(point[1])) throw new Error("Unreadable text path coordinate");
      return [Math.round((point[0] - origin[0]) * 10000) / 10000, Math.round((point[1] - origin[1]) * 10000) / 10000];
    }
    for (var i = 0; i < path.pathPoints.length; i++) {
      var p = path.pathPoints[i];
      result.push([relative(p.anchor), relative(p.leftDirection), relative(p.rightDirection), layoutValue(p, "pointType", "textPath.pathPoints[" + i + "]")]);
    }
    return result;
  }
  function snapshot(tf) {
    var size = readUniformFontState(tf).size;
    var fit = readAreaTextFitState(tf), lines = [], chars = [], paragraphs = [];
    var format = { contents:readContents(tf),
      frame:properties(tf, "orientation rowCount rowGutter columnCount columnGutter flowLinksHorizontally opticalAlignment spacing".split(" "), "frame"),
      matrix:properties(tf.matrix, "mValueA mValueB mValueC mValueD".split(" "), "matrix"),
      path:points(tf.textPath), chars:chars, paragraphs:paragraphs,
      styles:styleNames(tf.textRange.characterStyles), paragraph_styles:styleNames(tf.textRange.paragraphStyles)
    };
    var exactOverrides = [], normalizedOverrides = [];
    for (var i = 0; i < tf.characters.length; i++) {
      var ch = tf.characters[i], attr = ch.characterAttributes, state = properties(attr, characterKeys, "characters[" + i + "].characterAttributes");
      if (typeof state.autoLeading !== "boolean" || (!state.autoLeading && typeof state.leading !== "number"))
        throw new Error("Authored leading is unreadable");
      if (state.autoLeading) delete state.leading;
      state.font = attr.textFont.name;
      state.kerning = layoutValue(ch, "kerning", "characters[" + i + "]");
      state.fill = paint(attr.fillColor);
      state.stroke = paint(attr.strokeColor);
      state.styles = styleNames(ch.characterStyles);
      var local = overrides(ch.getLocalCharOverridesJSON(), size);
      exactOverrides.push(local.exact);
      normalizedOverrides.push(local.without_size);
      chars.push(state);
    }
    for (var j = 0; j < tf.paragraphs.length; j++) {
      var para = tf.paragraphs[j], raw = para.getLocalParaOverridesJSON();
      if (typeof raw !== "string") throw new Error("Paragraph overrides are unreadable");
      var paragraph = properties(para.paragraphAttributes, paragraphKeys, "paragraphs[" + j + "].paragraphAttributes");
      paragraph.styles = styleNames(para.paragraphStyles);
      paragraph.overrides = raw;
      paragraphs.push(paragraph);
    }
    for (var k = 0; k < tf.lines.length; k++) {
      var line = tf.lines[k];
      if (typeof line.start !== "number" || typeof line.end !== "number" || typeof line.contents !== "string")
        throw new Error("Visible line breaks are unreadable");
      lines.push([line.start - fit.complete_range_start, line.end - fit.complete_range_start, line.contents]);
    }
    var bounds = dpmReadBounds(tf, "geometric");
    if (!bounds) throw new Error("Text frame bounds are unavailable");
    return { size:size, fit:fit, lines:jsonStringify(lines), format:jsonStringify(format),
      overrides:jsonStringify(exactOverrides), normalized:jsonStringify(normalizedOverrides), bounds:bounds };
  }
  function sameLayout(a, b) {
    return closeEnough(a.bounds.width, b.bounds.width) && closeEnough(a.bounds.height, b.bounds.height)
      && closeEnough(a.size, b.size) && a.fit.overset === b.fit.overset && a.lines === b.lines
      && a.format === b.format && a.overrides === b.overrides;
  }
  function eligible(target) {
    return target && target.typename === "TextFrame" && getTextKind(target) === "area"
      && !target.locked && !target.hidden && target.editable === true;
  }
  function documentList() {
    var docs = [];
    for (var i = 0; i < app.documents.length; i++) docs.push(app.documents[i]);
    return docs;
  }
  function sameDocuments(expected) {
    var current = documentList();
    if (current.length !== expected.length) return false;
    for (var i = 0; i < expected.length; i++) {
      var found = false;
      for (var j = 0; j < current.length; j++) if (current[j] === expected[i]) found = true;
      if (!found) return false;
    }
    return true;
  }
  function documentState(doc) {
    return jsonStringify([doc.saved, doc.pageItems.length, doc.characterStyles.length, doc.paragraphStyles.length]);
  }
  function owningDocument(item) {
    var owner = item && item.parent;
    while (owner && owner.typename !== "Document") owner = owner.parent;
    return owner;
  }
  // Only disjoint top-level layers prove separation. Do not infer it
  // from layer names, baseline line breaks, or bounding boxes.
  function rootLayerIndex(item, doc) {
    var layer = item.layer;
    for (var depth = 0; depth < 128 && layer && layer.typename === "Layer"; depth++) {
      var parent = layer.parent;
      if (parent === doc) {
        for (var n = 0; n < doc.layers.length; n++) if (doc.layers[n] === layer) return n;
        break;
      }
      layer = parent;
    }
    throw new Error("Cannot prove wrap layer ownership");
  }
  function requireIndependentFrame(frame, doc) {
    var id = _getNativeUUID(frame);
    var observed = { target_uuid:id };
    independence = observed;
    function reference(item) {
      var result = { type:typeof item, truthy:!!item, is_null:item === null };
      if (item && typeof item === "object") {
        result.typename = item.typename;
        result.uuid = _getNativeUUID(item);
        result.same_target = result.typename === "TextFrame" && owningDocument(item) === doc &&
          (item === frame || (!!id && result.uuid === id));
      }
      return result;
    }
    function link(key) {
      try { return reference(frame[key]); }
      catch (error) { return { error:String(error) }; }
    }
    observed.previousFrame = link("previousFrame");
    observed.nextFrame = link("nextFrame");
    var story;
    try {
      story = frame.story;
      observed.story = { type:typeof story, truthy:!!story };
    } catch (error) {
      observed.story = { error:String(error) };
      throw error;
    }
    if (!story) throw new Error("Target Story is unavailable");
    var members, count;
    try {
      members = story.textFrames;
      count = members.length;
      observed.member_count_type = typeof count;
      if (typeof count === "number" || typeof count === "string") observed.member_count = count;
    } catch (error) {
      observed.member_count_error = String(error);
      throw error;
    }
    if (count !== 1) throw new Error("Expected one TextFrame in the target Story");
    observed.member = reference(members[0]);
    if (!observed.member.same_target) throw new Error("Sole Story member does not identify the target");
    function independentLink(value) { return value.is_null || value.same_target === true; }
    if (!independentLink(observed.previousFrame) || !independentLink(observed.nextFrame))
      throw new Error("Adjacent frame identity is different or unavailable");
    for (var i = 0; i < doc.pageItems.length; i++) {
      var other = doc.pageItems[i], wrapped = other.wrapped;
      if (wrapped === false) continue;
      if (wrapped !== true || rootLayerIndex(other, doc) === rootLayerIndex(frame, doc))
        throw new Error("Cannot exclude text wrap affecting the measurement");
    }
  }

  var originalDoc = (typeof __dpmBoundDocument !== "undefined" && __dpmBoundDocument) || app.activeDocument;
  var originalDocs = documentList();
  function findTarget() {
    return makeReadIdentityLookup(originalDoc, 0, null, true)(params.target_uuid).item;
  }
  var independence = null;
  var scratch = null, cleanup = "NOT_CREATED", originalWrites = 0, copyEquivalent = false;
  var code = "ISOLATION_UNSUPPORTED", original, fitted = null, iterations = 0;
  var target, originalFrame, beforeDoc, nativeId, legacyId, originalVerified = false;
  function currentTarget() {
    if (app.activeDocument !== originalDoc || !sameDocuments(originalDocs)) return null;
    var frame = findTarget();
    if (!eligible(frame) || _getNativeUUID(frame) !== nativeId || readItemIdentity(frame).uuid !== legacyId) return null;
    if (!nativeId && frame !== originalFrame) return null;
    return frame;
  }
  function details() {
    return { independence:independence, mutation_started:originalWrites > 0, original_writes:originalWrites,
      temp_document_cleanup:cleanup, copy_layout_equivalent:copyEquivalent, original_state_verified:originalVerified,
      original_font_size:original ? original.size : null, min_font_size:params.min_font_size,
      max_font_size:params.max_font_size, iterations:iterations,
      restoration:{ attempted:false, verified:false, state:originalWrites ? "NOT_ATTEMPTED" : "NOT_REQUIRED" } };
  }

  try {
    if (app.activeDocument !== originalDoc) throw new Error("Bound document is no longer active");
    target = findTarget();
    if (!eligible(target)) throw new Error("Expected an editable, visible AreaText frame");
    originalFrame = target;
    nativeId = _getNativeUUID(target);
    legacyId = readItemIdentity(target).uuid;
    requireIndependentFrame(target, originalDoc);
    original = snapshot(target);
    beforeDoc = documentState(originalDoc);

    // From this point an unconfirmed create or close can leave a scratch document.
    cleanup = "UNVERIFIED";
    code = "ISOLATED_MEASUREMENT_FAILED";
    scratch = app.documents.add(originalDoc.documentColorSpace);
    if (!scratch) throw new Error("Could not bind a new temporary document");
    for (var di = 0; di < originalDocs.length; di++) {
      if (scratch === originalDocs[di]) throw new Error("Temporary document resolved to an existing document");
    }
    if (!sameDocuments(originalDocs.concat([scratch])))
      throw new Error("Could not prove that only the temporary document opened");
    try {
      var copy = target.duplicate(scratch.activeLayer, ElementPlacement.PLACEATEND);
      var owner = owningDocument(copy);
      if (copy === target || owner !== scratch || !eligible(copy)) throw new Error("Copy is outside the isolated document or is not editable AreaText");
      requireIndependentFrame(copy, scratch);
      code = "COPY_LAYOUT_NOT_EQUIVALENT";
      var initialCopy = snapshot(copy);
      if (!sameLayout(original, initialCopy)) {
        var differences = [];
        if (!closeEnough(original.size, initialCopy.size)) differences.push("size");
        if (original.fit.overset !== initialCopy.fit.overset) differences.push("overflow");
        if (original.lines !== initialCopy.lines) differences.push("lines");
        if (original.overrides !== initialCopy.overrides) differences.push("character overrides");
        if (!closeEnough(original.bounds.width, initialCopy.bounds.width) ||
            !closeEnough(original.bounds.height, initialCopy.bounds.height)) differences.push("dimensions");
        var left = jsonParse(original.format), right = jsonParse(initialCopy.format);
        for (var field in left) if (left.hasOwnProperty(field) && jsonStringify(left[field]) !== jsonStringify(right[field]))
          differences.push(field);
        throw new Error("Cross-document layout mismatch: " + differences.join(", "));
      }
      copyEquivalent = true;
      code = "ISOLATED_MEASUREMENT_FAILED";
      function applyAndMeasure(size) {
        if (iterations >= MAX_SOLVER_ITERATIONS) throw new Error("Solver iteration limit reached");
        // A previous size override can survive a subsequent range assignment.
        // Each candidate starts from an independently verified original layout.
        if (iterations > 0) {
          if (owningDocument(copy) !== scratch || app.activeDocument !== scratch)
            throw new Error("Lost isolated copy ownership");
          copy.remove();
          copy = target.duplicate(scratch.activeLayer, ElementPlacement.PLACEATEND);
          if (copy === target || owningDocument(copy) !== scratch || !eligible(copy))
            throw new Error("Replacement probe is not isolated");
          requireIndependentFrame(copy, scratch);
          if (!sameLayout(original, snapshot(copy))) {
            copyEquivalent = false;
            throw new Error("Replacement probe initial layout differs");
          }
        }
        if (size !== original.size) copy.textRange.characterAttributes.size = size;
        var actual = readUniformFontState(copy).size;
        if (!closeEnough(actual, size)) throw new Error("Probe font size did not verify: requested " + size + ", observed " + actual);
        iterations++;
        return { size:actual, has_text_overflow:readAreaTextFitState(copy).overset };
      }
      var minimum = applyAndMeasure(params.min_font_size);
      function verifyProbe(measurement) {
        var sample = snapshot(copy);
        if (!closeEnough(sample.size, measurement.size) || sample.fit.overset !== measurement.has_text_overflow ||
            !sameFormattingAfterResize(original, sample) ||
            !closeEnough(sample.bounds.width, original.bounds.width) || !closeEnough(sample.bounds.height, original.bounds.height))
          throw new Error("Isolated probe formatting, dimensions, size or fit did not verify");
        return sample;
      }
      if (minimum.has_text_overflow) verifyProbe(minimum);
      else {
        fitted = minimum.size;
        if (!closeEnough(params.min_font_size, params.max_font_size)) {
          var maximum = applyAndMeasure(params.max_font_size);
          if (!maximum.has_text_overflow) fitted = maximum.size;
          else {
            var low = minimum.size, high = params.max_font_size;
            while ((high - low) > SIZE_PRECISION_PT && iterations < MAX_SOLVER_ITERATIONS - 1) {
              var attempt = applyAndMeasure(low + (high - low) / 2);
              if (attempt.has_text_overflow) high = attempt.size;
              else { low = attempt.size; fitted = attempt.size; }
            }
          }
        }
        var predicted = applyAndMeasure(fitted);
        var candidate = verifyProbe(predicted);
        if (predicted.has_text_overflow)
          throw new Error("Candidate formatting or fit did not verify in the temporary document");
      }
    } finally {
      scratch.close(SaveOptions.DONOTSAVECHANGES);
      if (!sameDocuments(originalDocs)) throw new Error("Temporary document closure did not verify");
      cleanup = "VERIFIED";
    }

    code = "ORIGINAL_TARGET_CHANGED";
    target = currentTarget();
    if (!target || documentState(originalDoc) !== beforeDoc) throw new Error("Original document or target changed after measurement");
    requireIndependentFrame(target, originalDoc);
    var beforeCommit = snapshot(target);
    if (!sameLayout(original, beforeCommit) || !dpmBoundsMatch(original.bounds, beforeCommit.bounds, SIZE_TOLERANCE_PT))
      throw new Error("Original text, formatting, or geometry changed after measurement");
    originalVerified = true;

    if (fitted === null) {
      var noFit = details();
      noFit.has_text_overflow = true;
      failure("NO_FIT_IN_RANGE", "Text still overflows at min_font_size in the verified isolated copy.", "FAILED_NO_MUTATION", noFit);
    } else {
      code = "FINAL_VERIFICATION_FAILED";
      originalWrites = 1;
      target.textRange.characterAttributes.size = fitted;
      target = currentTarget();
      if (!target) throw new Error("Target identity could not be confirmed after commit");
      var first = snapshot(target);
      target = currentTarget();
      if (!target) throw new Error("Target identity changed between commit readbacks");
      var second = snapshot(target);
      function verified(s) {
        return closeEnough(s.size, fitted) && !s.fit.overset && s.lines === candidate.lines
          && sameFormattingAfterResize(original, s)
          && dpmBoundsMatch(original.bounds, s.bounds, SIZE_TOLERANCE_PT);
      }
      if (!verified(first) || !verified(second)) throw new Error("Committed font size, layout, or formatting could not be confirmed");
      var result = details();
      result.success = true;
      result.target_uuid = params.target_uuid;
      result.fitted_font_size = fitted;
      result.has_text_overflow = false;
      result.verification = { passed:true, target_identity_revalidated:true,
        font_size_first_read:first.size, font_size_second_read:second.size,
        has_text_overflow_first_read:false, has_text_overflow_second_read:false,
        overset_detector:{ method:first.fit.method, first_read:first.fit, second_read:second.fit },
        content_and_leading_unchanged:true, geometric_bounds_before:original.bounds,
        geometric_bounds_after:second.bounds, frame_geometry_unchanged:true,
        visible_bounds_after:dpmReadBounds(target, "visible") };
      writeResultFile(RESULT_PATH, result);
    }
  } catch (error) {
    if (cleanup === "UNVERIFIED") code = "TEMP_DOCUMENT_CLEANUP_UNVERIFIED";
    // Copy/probe failures with confirmed cleanup still require proof that no
    // source-side change accompanied the cross-document operation.
    if (cleanup === "VERIFIED" && !originalWrites && !originalVerified) {
      try {
        var unchanged = currentTarget();
        if (unchanged && documentState(originalDoc) === beforeDoc) {
          var observed = snapshot(unchanged);
          originalVerified = sameLayout(original, observed) && dpmBoundsMatch(original.bounds, observed.bounds, SIZE_TOLERANCE_PT);
        }
      } catch (_) { /* missing evidence stays unverified */ }
    }
    var safe = !originalWrites && (cleanup === "NOT_CREATED" || (cleanup === "VERIFIED" && originalVerified));
    failure(code, error.message, safe ? "FAILED_NO_MUTATION" : "ISOLATION_UNVERIFIED", details());
  }
} catch (error) {
  writeResultFile(RESULT_PATH, { success:false, code:"AUTO_FIT_FAILED", message:error.message, line:error.line, state:"ISOLATION_UNVERIFIED" });
}

`;

export function register(server: McpServer): void {
  server.registerTool('auto_fit_text', {
    title: 'Auto Fit Area Text',
    description: 'Fit one editable, visible AreaText frame by changing only its uniform font size within an inclusive point-size range. Measures candidate sizes in a verified independent copy and commits once. Text that cannot be copied with equivalent layout is refused.',
    inputSchema: autoFitTextSchema,
    annotations: WRITE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, params, {
    timeoutMs: 60_000,
    includeTiming: true,
    activate: false,
  }));
}
