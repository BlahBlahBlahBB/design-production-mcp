import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { documentWriteTargetSchema } from '../document-identity.js';
import { executeToolJsx, formatToolResult } from '../tool-executor.js';
import { coordinateSystemSchema } from '../session.js';
import { COLOR_HELPERS_JSX, TEXT_APPEARANCE_HELPERS_JSX, WRITE_IDEMPOTENT_ANNOTATIONS, colorSchema } from '../modify/shared.js';

import { executeReadPage, hasPageOptions, pageFields, READ_PAGE_JSX, READ_TREE_JSX } from './read-page.js';

/** One call, one transport, one JSX execution for document-wide conditional work. */
export const findObjectsJsx = `
${READ_PAGE_JSX}
${READ_TREE_JSX}
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else { try {
  var params = readParamsFile(PARAMS_PATH);
  var pinned = typeof __dpmBoundDocument !== "undefined" && __dpmBoundDocument;
  var doc = pinned || app.activeDocument;
  var coordSystem = params.coordinate_system || "artboard-web";
  ${COLOR_HELPERS_JSX}
  ${TEXT_APPEARANCE_HELPERS_JSX}
  var queryOnly = params.set_properties === undefined;
  var artboardRects = pinned ? _getArtboardRects(doc) : null;
  var matched = [], results = [], seen = {}, failures = [], skipped = [];
  function colorsMatch(actual, expected) {
    var tol = expected.tolerance !== undefined ? expected.tolerance : 5;
    if (!actual || !expected) return false;
    if (expected.type === "cmyk") { try { return actual.typename === "CMYKColor" && Math.abs(actual.cyan - expected.c) <= tol && Math.abs(actual.magenta - expected.m) <= tol && Math.abs(actual.yellow - expected.y) <= tol && Math.abs(actual.black - expected.k) <= tol; } catch (e) { if (queryOnly) throw e; return false; } }
    if (expected.type === "rgb") { try { return actual.typename === "RGBColor" && Math.abs(actual.red - expected.r) <= tol && Math.abs(actual.green - expected.g) <= tol && Math.abs(actual.blue - expected.b) <= tol; } catch (e2) { if (queryOnly) throw e2; return false; } }
    return false;
  }
  function itemFillColor(item) { try { return item.typename === "TextFrame" ? item.textRange.characterAttributes.fillColor : (item.filled ? item.fillColor : null); } catch (e) { if (queryOnly) throw e; return null; } }
  function itemStrokeColor(item) { try { return item.typename === "TextFrame" ? item.textRange.characterAttributes.strokeColor : (item.stroked ? item.strokeColor : null); } catch (e) { if (queryOnly) throw e; return null; } }
  function typeMatches(item, type) {
    var wanted = params.object_types || (params.type ? [params.type] : null);
    if (!wanted || wanted.length === 0) return true;
    var actual = type || getItemType(item); for (var i = 0; i < wanted.length; i++) if (wanted[i] === actual) return true;
    return false;
  }
  function matches(item, artboard, type) {
    if (!typeMatches(item,type)) return false;
    if (params.name) { try { if ((item.name || "").indexOf(params.name) < 0) return false; } catch (e) { if (queryOnly) throw e; return false; } }
    if (params.text_content) { if (item.typename !== "TextFrame") return false; try { if ((item.contents || "").indexOf(params.text_content) < 0) return false; } catch (e2) { if (queryOnly) throw e2; return false; } }
    if (params.layer_name && getParentLayerName(item) !== params.layer_name) return false;
    if (params.artboard_index !== undefined && (artboard !== undefined ? artboard : getArtboardIndexForItem(item, null, artboardRects)) !== params.artboard_index) return false;
    if (params.fill_color && !colorsMatch(itemFillColor(item), params.fill_color)) return false;
    if (params.stroke_color && !colorsMatch(itemStrokeColor(item), params.stroke_color)) return false;
    if (params.font_name) { if (item.typename !== "TextFrame") return false; try { var found = false; for (var tr = 0; tr < item.textRanges.length; tr++) { var font = item.textRanges[tr].characterAttributes.textFont; if ((font.family || "").indexOf(params.font_name) >= 0 || (font.name || "").indexOf(params.font_name) >= 0) { found = true; break; } } if (!found) return false; } catch (e3) { if (queryOnly) throw e3; return false; } }
    if (params.font_size) { if (item.typename !== "TextFrame") return false; try { var size = item.textRanges[0].characterAttributes.size; if (params.font_size.min !== undefined && size < params.font_size.min) return false; if (params.font_size.max !== undefined && size > params.font_size.max) return false; } catch (e4) { if (queryOnly) throw e4; return false; } }
    return true;
  }
  function applyProperties(item, uuid) {
    var props = params.set_properties; if (!props) return true;
    if (item.locked || item.hidden) { skipped.push({ uuid: uuid, reason: item.locked ? "locked" : "hidden" }); return false; }
    try {
      if (typeof props.fill !== "undefined") { if (item.typename === "TextFrame") applyTextAppearance(item, props.fill, void 0); else if (!props.fill || props.fill.type === "none") item.filled = false; else { item.fillColor = createColor(props.fill); item.filled = true; } }
      if (typeof props.stroke !== "undefined" || typeof props.stroke_width === "number") {
        var stroke = {}; if (typeof props.stroke !== "undefined") stroke.color = props.stroke; if (typeof props.stroke_width === "number") stroke.width = props.stroke_width;
        if (item.typename === "TextFrame") applyTextAppearance(item, void 0, stroke);
        else { if (typeof stroke.width === "number") item.strokeWidth = stroke.width; if (stroke.color && stroke.color.type === "none") item.stroked = false; else if (stroke.color) { item.strokeColor = createColor(stroke.color); item.stroked = true; } }
      }
      return true;
    } catch (e) { failures.push({ uuid: uuid, reason: e.message }); return false; }
  }
  function resultFor(item, uuid, identity, rawBounds, artboard, type) {
    var fields = params.return_fields || ["uuid", "type", "name", "bounds"], result = {};
    for (var fi = 0; fi < fields.length; fi++) {
      var field = fields[fi];
      if (field === "uuid") { result.uuid = uuid; if (identity) result.identity_status = identity.identity_status; }
      else if (field === "type") result.type = type || getItemType(item);
      else if (field === "name") { try { result.name = item.name || ""; } catch (ignoreName) { if (queryOnly) throw ignoreName; } }
      else if (field === "bounds") {
        var rect=null;
        if (coordSystem !== "document" || !queryOnly) {
          if (artboard === undefined) artboard=getArtboardIndexForItem(item, null, artboardRects);
          rect=getArtboardRectByIndex(artboard, pinned);
        }
        result.bounds=getBounds(item,coordSystem,rect,rawBounds);
        if (queryOnly && coordSystem === "artboard-web") {
          result.bounds_space=rect ? "artboard-web" : "document-web";
          result.bounds_artboard_index=rect ? artboard : null;
        }
      }
      else if (field === "text_content" && item.typename === "TextFrame") { try { result.text_content = item.contents; } catch (ignoreText) { if (queryOnly) throw ignoreText; } }
      else if (field === "font" && item.typename === "TextFrame") { try { var f = item.textRanges[0].characterAttributes.textFont; result.font = { name: f.name, family: f.family }; } catch (ignoreFont) { if (queryOnly) throw ignoreFont; } }
      else if (field === "appearance") result.appearance = { fill: colorToObject(itemFillColor(item)), stroke: colorToObject(itemStrokeColor(item)) };
      else if (field === "layer") result.layer = getParentLayerName(item);
    }
    return result;
  }
  function runQuery() {
    var page=dpmReadPage(doc,params,coordSystem), querySeen={};
    function project(item,path,type) {
      var fields=params.return_fields, bounds, artboard;
      if (params.artboard_index !== undefined) {
        bounds=item.geometricBounds;
        artboard=getArtboardIndexForItem(item,bounds);
        if (artboard !== params.artboard_index) return null;
      }
      if (!matches(item,artboard,type)) return null;
      if (coordSystem !== "document" && artboard === undefined && (!fields || dpmHasField(fields,"bounds"))) {
        bounds=item.geometricBounds;
        artboard=getArtboardIndexForItem(item,bounds);
      }
      var identity=null;
      if (params.scope !== "document-tree" || !fields || dpmHasField(fields,"uuid")) identity=readItemIdentity(item);
      if (params.scope !== "document-tree" && identity.identity_status === "NATIVE") {
        var key="$"+identity.uuid;
        if (querySeen[key]) return null;
        querySeen[key]=true;
      }
      var result=resultFor(item,identity ? identity.uuid : null,identity,bounds,artboard,type);
      if (params._bounded_read) result.location=path;
      return result;
    }
    function visitLayer(index) {
      var items, count, path="/layers/"+index;
      try { items=doc.layers[index].pageItems; count=items.length; }
      catch (_) { page.issue(path,"ITEM_COLLECTION_UNAVAILABLE"); return; }
      for (var j=0; j<count && page.active(); j++) {
        var at=path+"/items/"+j;
        if (!page.visit(at,function(){return project(items[j],at);},
          function(){return readItemIdentity(items[j]).uuid;},true)) break;
      }
    }
    if (params.scope === "document-tree") dpmWalkReadTree(doc,page,{
      depth:Infinity, descendGroups:true,
      item:function(item,type,path){return project(item,path,type);}
    });
    else for (var l=0; l<doc.layers.length && page.active(); l++) {
      if (!page.visit("/layers/"+l,function(){return null;},function(){return doc.layers[l].name;})) break;
      visitLayer(l);
    }
    var result=page.result();
    result.objects=result.rows; delete result.rows;
    result.success=result.status === "COMPLETE" || (result.status === "TRUNCATED" && result.unread_range_count === 0);
    result.matched_count=result.objects.length;
    result.success_count=result.objects.length;
    result.fail_count=result.unread_range_count;
    result.failed_objects=result.unread_ranges;
    result.skipped_count=0; result.skipped_objects=[];
    return result;
  }
  if (queryOnly) {
    writeResultFile(RESULT_PATH,runQuery());
  } else {
  var lookup = pinned ? makeReadIdentityLookup(doc, 0, null, true) : null;
  function collect(container) {
    for (var i = 0; i < container.pageItems.length; i++) {
      var item = container.pageItems[i], uuid;
      if (pinned) {
        if (!matches(item)) continue;
        var identity = readItemIdentity(item);
        uuid = identity.uuid;
        if (!uuid) return {code:"IDENTITY_UNAVAILABLE_OR_NOT_FOUND",uuid:null};
        if (identity.identity_status === "LEGACY") {
          var resolved = lookup.fromIndex(uuid);
          if (!resolved.item || resolved.item !== item) return {code:resolved.code || "AMBIGUOUS_LEGACY_UUID",uuid:uuid};
        }
      } else {
        uuid = ensureUUID(item);
      }
      var key = pinned ? "$"+uuid : uuid;
      if (seen[key]) continue;
      seen[key] = true;
      if (pinned || matches(item)) matched.push({ item: item, uuid: uuid });
    }
  }
  for (var li = 0; li < doc.layers.length; li++) {
    var rejection = collect(doc.layers[li]);
    if (rejection) {
      dpmRejectWriteIdentity(rejection.code, rejection.uuid);
      return;
    }
  }
  var updated = 0; for (var mi = 0; mi < matched.length; mi++) if (applyProperties(matched[mi].item, matched[mi].uuid)) updated++;
  for (var ri = 0; ri < matched.length; ri++) results.push(resultFor(matched[ri].item, matched[ri].uuid));
  var failed = failures.concat(skipped);
  writeResultFile(RESULT_PATH, { success: failed.length === 0, matched_count: matched.length, success_count: params.set_properties ? updated : matched.length, fail_count: failures.length, failed_objects: failures, skipped_count: skipped.length, skipped_objects: skipped, objects: results, coordinateSystem: coordSystem });
  }
} catch (e) { writeResultFile(RESULT_PATH, { error: true, message: "find_objects: " + e.message, line: e.line }); } }
`;

const matchColorSchema = z.object({ type: z.enum(['cmyk', 'rgb']), c: z.number().optional(), m: z.number().optional(), y: z.number().optional(), k: z.number().optional(), r: z.number().optional(), g: z.number().optional(), b: z.number().optional(), tolerance: z.number().optional() }).optional();
const setPropertiesSchema = z.object({ fill: colorSchema, stroke: colorSchema, stroke_width: z.number().min(0).optional() }).refine((value) => value.fill !== undefined || value.stroke !== undefined || value.stroke_width !== undefined, { message: 'Provide at least one property to update.' });

export function register(server: McpServer): void {
  server.registerTool('find_objects', {
    title: 'Find Objects',
    description: 'Batch query and optional bulk-update tool. Prefer it for document-wide conditional work (for example, all text matching a condition) instead of structural browsing followed by per-object writes. Query using object_types, text_content, fill/stroke, font, name, layer, or artboard. Set set_properties for one safe bulk update in the same JSX execution; TextFrame fill/stroke updates use character attributes. The default query keeps the existing layer collection scope. Use scope document-tree to include direct group children and sublayers. Paging and scope apply only in query mode. Return only requested return_fields. Do not use it when UUIDs are already known: use set_appearance for a shared change or modify_objects for different changes. Locked and hidden objects are never implicitly changed.',
    inputSchema: {
      object_types: z.array(z.enum(['text', 'path', 'image', 'group', 'compound-path', 'symbol'])).min(1).optional().describe('Object types to match; use ["text"] for all editable text.'),
      type: z.enum(['text', 'path', 'image', 'group', 'compound-path', 'symbol']).optional().describe('Compatibility alias for one object type.'),
      text_content: z.string().optional(), name: z.string().optional(), layer_name: z.string().optional(),
      fill_color: matchColorSchema, stroke_color: matchColorSchema, font_name: z.string().optional(), font_size: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(), artboard_index: z.number().int().min(0).optional(),
      return_fields: z.array(z.enum(['uuid', 'type', 'name', 'bounds', 'appearance', 'text_content', 'font', 'layer'])).min(1).optional().describe('Fields to return. Defaults to uuid, type, name, and bounds.'),
      ...pageFields,
      scope: z.enum(['legacy', 'document-tree']).optional().describe('Query scope. Defaults to the original top-level layer collections.'),
      set_properties: setPropertiesSchema.optional().describe('Optional bulk update for every match: fill, stroke, and/or stroke_width.'), coordinate_system: coordinateSystemSchema,
      document_target: documentWriteTargetSchema.optional().describe('Active-document constraint for set_properties only. Use a token or exact path from list_documents.'),
    }, annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
  }, async (params) => {
    const paged = hasPageOptions(params);
    if (params.set_properties !== undefined && (paged || params.scope !== undefined)) return formatToolResult({
      error: true, code: 'QUERY_OPTIONS_REQUIRE_READ_MODE', message: 'Pagination and scope apply only when set_properties is omitted.',
    });
    return paged ? executeReadPage('find_objects', findObjectsJsx, params) : executeToolJsx(findObjectsJsx, params);
  });
}
