import { batchBoundsFields, EXPLICIT_BOUNDS_JSX } from '../geometry.js';

export function validateBatchBoundsOptions(params: {
  uuids?: string[]; fields?: string[];
  depth?: number; artboard_index?: number; limit?: number; cursor?: string;
}): string | undefined {
  if (!params.uuids?.length || params.uuids.length > 100 || params.uuids.some(id => id.length > 128)) {
    return 'DPM_BATCH_BOUNDS_TARGET_LIMIT: Supply 1–100 UUIDs, each at most 128 characters.';
  }
  const supportedFields = ['uuid', 'type', ...batchBoundsFields];
  if (params.fields?.some(field => !supportedFields.includes(field))
    || params.depth !== undefined || params.artboard_index !== undefined || params.limit !== undefined || params.cursor !== undefined) {
    return 'DPM_BATCH_BOUNDS_OPTIONS_UNSUPPORTED: Batch bounds reads only explicit UUIDs, without tree filters, paging or legacy field projections. UUID and type are included.';
  }
}

export const BATCH_BOUNDS_JSX = `
${EXPLICIT_BOUNDS_JSX}
function nativeBounds(item, property, stats) {
  stats[property]++;
  var value, raw=[];
  try {
    value=item[property];
    if (!value || value.length !== 4) return {status:"UNAVAILABLE",code:"NATIVE_BOUNDS_INVALID"};
    for (var i=0; i<4; i++) {
      var n=value[i];
      if (typeof n !== "number" || !isFinite(n)) return {status:"UNAVAILABLE",code:"NATIVE_BOUNDS_INVALID"};
      raw.push(n);
    }
  } catch (_) { return {status:"UNAVAILABLE",code:"NATIVE_BOUNDS_READ_FAILED"}; }
  var rect=dpmNormalizeBounds(raw);
  if (!isFinite(rect.width) || !isFinite(rect.height)) {
    return {status:"UNAVAILABLE",code:"NATIVE_BOUNDS_DIMENSIONS_INVALID",native_document_bounds:raw};
  }
  return {status:"COMPLETE",native_document_bounds:raw,rect:rect};
}
function projectedBounds(value, coords, artboard) {
  if (!value.rect) return value;
  var rect=value.rect, raw=value.native_document_bounds;
  var reversed=raw[0] > raw[2] || raw[1] < raw[3];
  value.normalization=reversed ? "MIN_MAX" : "NONE";
  value.bounds_validity=reversed ? "REVERSED" : (rect.width === 0 || rect.height === 0 ? "DEGENERATE" : "POSITIVE_AREA");
  value.degenerate_axes=[];
  if (rect.width === 0) value.degenerate_axes.push("width");
  if (rect.height === 0) value.degenerate_axes.push("height");
  value.normalized_bounds=getBounds(null,coords,artboard,[rect.left,rect.top,rect.right,rect.bottom]);
  delete value.rect;
  return value;
}
function batchBounds(doc, params) {
  var coordinate=params.coordinate_system;
  var result={
    status:"UNAVAILABLE",requested_count:params.uuids.length,returned_count:0,complete_count:0,partial_count:0,
    duplicates_ignored:0,objects:[],failed_objects:[],
    coordinateSystem:coordinate,unit:"pt",native_bounds_space:"document",native_bounds_order:"left,top,right,bottom",
    artboard_reference_rule:"FIRST_ARTBOARD_CONTAINING_GEOMETRIC_CENTER",
    visible_extent_scope:"DOM_STROKE_INCLUSIVE; NO VERIFIED PIXEL, CLIPPING, LIVE_EFFECT OR PLUGIN_EXTENT",
    stats:{target_lookup_count:0,native_lookup_count:0,fallback_objects_inspected:0,geometricBounds:0,visibleBounds:0}
  };
  var scale;
  try { scale=doc.scaleFactor; } catch (_) {}
  result.native_scale_status=typeof scale === "number" && scale === 1 ? "UNIT_SCALE" : "UNVERIFIED";
  if ((typeof scale === "number" && scale !== 1) ||
      (typeof CoordinateSystem !== "undefined" && app.coordinateSystem !== CoordinateSystem.DOCUMENTCOORDINATESYSTEM)) {
    result.code="BATCH_BOUNDS_NATIVE_COORDINATE_CONTEXT_UNSUPPORTED";
    return result;
  }
  var artboards=null;
  try {
    var rects=[];
    for (var i=0; i<doc.artboards.length; i++) rects.push(doc.artboards[i].artboardRect);
    artboards=rects;
  } catch (_) {}
  var requested=params.fields, geometric=false, visible=false;
  for (var i=0; i<requested.length; i++) {
    if (requested[i] === "geometric_bounds") geometric=true;
    if (requested[i] === "visible_bounds") visible=true;
  }
  var lookup=makeReadIdentityLookup(doc,params.scan_limit || 2000,result.stats), seen={};
  for (var i=0; i<params.uuids.length; i++) {
    var id=params.uuids[i], key="$"+id, found;
    if (seen[key]) { result.duplicates_ignored++; continue; }
    seen[key]=true;
    result.stats.target_lookup_count++;
    try { found=lookup(id); } catch (_) { found={code:"UUID_LOOKUP_UNAVAILABLE"}; }
    if (!found.item) {
      result.failed_objects.push({requested_uuid:id,status:"UNAVAILABLE",reasons:{identity:found.code}});
      continue;
    }
    var item=found.item, identity=found.identity || readItemIdentity(item);
    var row={requested_uuid:id,uuid:identity.uuid,identity_status:identity.identity_status,type:null,
      mutation_eligibility:"NOT_EVALUATED"};
    var reasons={}, read=0;
    try {
      row.type=getItemType(item);
      if (row.type === "group" && found.identity) {
        // UUID lookup can mis-wrap placed artwork and compound paths as GroupItem.
        var groupVerified=false;
        try { groupVerified=typeof item.clipped === "boolean"; } catch (_) {}
        if (!groupVerified) {
          var typed=lookup.fromIndex(id);
          if (typed.item) { item=typed.item; row.type=getItemType(item); }
          else { row.type=null; reasons.type=typed.code; }
        }
      }
    } catch (_) { row.type=null; reasons.type="OBJECT_TYPE_UNAVAILABLE"; }
    if (row.type === "group") {
      try { row.group_contents=item.pageItems.length === 0 ? "EMPTY" : "PRESENT"; }
      catch (_) { row.group_contents="UNAVAILABLE"; }
    }
    // Geometry also determines the shared coordinate origin and area check in visible-only mode.
    var g=nativeBounds(item,"geometricBounds",result.stats);
    var index=g.rect && artboards ? getArtboardIndexForItem(item,g.native_document_bounds,artboards) : null;
    row.object_artboard_index=index >= 0 ? index : null;
    row.artboard_reference_status=index === null ? "UNAVAILABLE" : (index < 0 ? "OUTSIDE" : "RESOLVED");
    var board=index !== null && index >= 0 && coordinate === "artboard-web" ? artboards[index] : null;
    var effective=coordinate === "artboard-web" && index === null ? "document" : coordinate;
    row.bounds_space=effective === "artboard-web" && !board ? "document-web" : effective;
    row.bounds_artboard_index=board ? index : null;
    row.layout_area_check=!g.rect ? "UNAVAILABLE" :
      (g.native_document_bounds[0] < g.native_document_bounds[2] && g.native_document_bounds[1] > g.native_document_bounds[3]
        ? "POSITIVE_GEOMETRIC_AREA" : "NOT_POSITIVE_OR_REVERSED");
    if (geometric) {
      row.geometric_bounds=projectedBounds(g,effective,board);
      if (g.status === "COMPLETE") read++; else reasons.geometric_bounds=g.code;
    }
    if (visible) {
      var v=nativeBounds(item,"visibleBounds",result.stats);
      row.visible_bounds=projectedBounds(v,effective,board);
      if (v.status === "COMPLETE") read++; else reasons.visible_bounds=v.code;
    }
    if (coordinate === "artboard-web" && index === null) reasons.artboard_reference="ARTBOARD_REFERENCE_UNAVAILABLE";
    var complete=read === (geometric && visible ? 2 : 1) && !reasons.type && !reasons.artboard_reference;
    row.status=complete ? "COMPLETE" : (read > 0 ? "PARTIAL" : "UNAVAILABLE");
    if (complete) result.complete_count++;
    else {
      if (read > 0) result.partial_count++;
      result.failed_objects.push({requested_uuid:id,status:row.status,reasons:reasons});
    }
    result.objects.push(row);
  }
  result.returned_count=result.objects.length;
  if (!result.failed_objects.length) result.status="COMPLETE";
  else if (result.complete_count || result.partial_count) result.status="PARTIAL";
  return result;
}
var preflight=preflightChecks();
if (preflight) writeResultFile(RESULT_PATH,preflight);
else {
  var doc=typeof __dpmBoundDocument !== "undefined" && __dpmBoundDocument ? __dpmBoundDocument : app.activeDocument;
  writeResultFile(RESULT_PATH,batchBounds(doc,readParamsFile(PARAMS_PATH)));
}
`;
