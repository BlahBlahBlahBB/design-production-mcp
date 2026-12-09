import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx, formatToolResult } from '../tool-executor.js';
import { coordinateSystemSchema } from '../session.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';
import { executeReadPage, hasPageOptions, pageFields, READ_PAGE_JSX, READ_TREE_JSX } from './read-page.js';
import { DOCUMENT_IDENTITY_JSX, documentRuntimeKey, documentWriteTargetSchema } from '../document-identity.js';
import { batchBoundsFields, isBatchBoundsInput } from '../geometry.js';
import { BATCH_BOUNDS_JSX, validateBatchBoundsOptions } from './batch-bounds.js';

const MAX_BATCH_BOUNDS_TEXT_BYTES = 512 * 1024;

export const documentStructureJsx = `
${READ_PAGE_JSX}
${READ_TREE_JSX}
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  var params = readParamsFile(PARAMS_PATH), doc = app.activeDocument;
  var maxDepth = params.depth !== undefined ? params.depth : 999;
  var filterArtboard = params.artboard_index !== undefined ? params.artboard_index : -1;
  var coord = params.coordinate_system || "artboard-web";
  var unread=[], failures=0, count=0, traversed=0, depthLimited=false;

  function issue(path,code) {
    failures++;
    if (unread.length < 64) unread.push({location:path,code:code});
  }
  function itemFields(item,type,fields) {
    var out={}, ab=-1, bounds;
    if (filterArtboard >= 0 || dpmHasField(fields,"bounds")) bounds=item.geometricBounds;
    if (filterArtboard >= 0 || (bounds && coord !== "document")) ab=getArtboardIndexForItem(item,bounds);
    if (filterArtboard >= 0 && ab !== filterArtboard) return null;
    for (var f=0; f<fields.length; f++) {
      var key=fields[f];
      if (key === "uuid") {
        var identity=readItemIdentity(item);
        out.uuid=identity.uuid; out.identity_status=identity.identity_status;
      } else if (key === "name") out.name=item.name || "";
      else if (key === "type") out.type=type;
      else if (key === "zIndex") out.zIndex=getZIndex(item);
      else if (key === "bounds") {
        var rect=coord === "document" ? null : getArtboardRectByIndex(ab);
        out.bounds=getBounds(item,coord,rect,bounds);
        if (coord === "artboard-web") {
          out.bounds_space=rect ? "artboard-web" : "document-web";
          out.bounds_artboard_index=rect ? ab : null;
        }
      }
      else if (key === "visible") out.visible=!item.hidden;
      else if (key === "locked") out.locked=item.locked;
      else if (key === "clipped" && type === "group") out.clipped=item.clipped === true;
    }
    return out;
  }
  var defaultFields=["uuid","name","type","zIndex","bounds"];

  function items(container,depth,path,node) {
    var list, length, children=[];
    try { list=container.pageItems; length=list.length; }
    catch (_) { issue(path,"ITEM_COLLECTION_UNAVAILABLE"); node.children_status="UNAVAILABLE"; return; }
    node.children=children;
    if (depth >= maxDepth) {
      if (length > 0) { depthLimited=true; node.children_status="TRUNCATED"; }
      return;
    }
    for (var i=0; i<length; i++) {
      var at=path+"/items/"+i;
      traversed++;
      try {
        var item=list[i], type=getItemType(item), child=itemFields(item,type,defaultFields);
        if (!child) continue;
        count++;
        if (type === "group") items(item,depth+1,at,child);
        children.push(child);
      } catch (_) { issue(at,"OBJECT_READ_FAILED"); node.children_status="PARTIAL"; }
    }
  }
  function layers(container,depth,path,dest,parent) {
    var list, length;
    try { list=container.layers; length=list.length; }
    catch (_) { issue(path,"LAYER_COLLECTION_UNAVAILABLE"); parent.children_status="PARTIAL"; return; }
    for (var i=0; i<length; i++) {
      var at=path+"/layers/"+i;
      try {
        var layer=list[i], out={name:layer.name,visible:layer.visible,locked:layer.locked,zIndex:0};
        try { out.zIndex=layer.zOrderPosition; } catch (_) {}
        items(layer,depth,at,out);
        if (depth < maxDepth) {
          if (!out.children) out.children=[];
          layers(layer,depth+1,at,out.children,out);
        } else if (layer.layers.length) { depthLimited=true; out.children_status="TRUNCATED"; }
        dest.push(out);
      } catch (_) { issue(at,"LAYER_READ_FAILED"); }
    }
  }

  if (params._bounded_read && params.artboard_index !== undefined && (filterArtboard < 0 || filterArtboard >= doc.artboards.length || Math.floor(filterArtboard) !== filterArtboard)) {
    writeResultFile(RESULT_PATH,{status:"UNAVAILABLE",code:"INVALID_ARTBOARD_INDEX",coordinateSystem:coord,returned_count:0,remaining_results:null,next_cursor:null});
  } else if (params._bounded_read) {
    var page=dpmReadPage(doc,params,coord), wanted=params.fields || defaultFields;
    var issuer=typeof __dpmObjectReferenceIssuer !== "undefined" && __dpmObjectReferenceIssuer;
    // Keep host references out of both the projection and the paging checkpoint.
    var projected=issuer ? {} : null;
    function project(item,type,path,parent) {
      var row=itemFields(item,type,wanted);
      if (!row) return null;
      row.kind="object"; row.location=path; row.parent_location=parent;
      if (projected) projected[path]=item;
      if (type === "group") {
        try { row.children_status=item.pageItems.length === 0 ? "EMPTY" : "PRESENT"; }
        catch (_) { row.children_status="UNAVAILABLE"; if (params.uuids) page.issue(path,"ITEM_COLLECTION_UNAVAILABLE"); }
      }
      return row;
    }
    if (params.uuids) {
      var lookup=makeReadIdentityLookup(doc,params.scan_limit || 2000);
      var requested={};
      for (var i=0; i<params.uuids.length && page.active(); i++) (function(index){
        var path="/uuids/"+index, uuid=params.uuids[index];
        if (requested["$"+uuid]) return;
        requested["$"+uuid]=true;
        page.visit(path,function() {
          var found=lookup(uuid);
          if (!found.item) { page.issue(path,found.code); return null; }
          return project(found.item,getItemType(found.item),path,null);
        },function(){return uuid;},true);
      })(i);
    } else dpmWalkReadTree(doc,page,{
      depth:maxDepth, descendGroups:true, item:project,
      layer:function(layer,path,parent) {
        return {kind:"layer",location:path,parent_location:parent || null,name:layer.name,visible:layer.visible,locked:layer.locked,zIndex:layer.zOrderPosition};
      }
    });
    var result=page.result(), rows=result.rows, objects=0;
    var slot=null, legacyLookup=null;
    if (issuer && rows.length) {
      try {
        var backing=dpmBacking(doc);
        if (backing.status !== "UNAVAILABLE") {
          slot=dpmRememberOpenDocument(doc,backing,issuer.runtime,issuer.documentSeed);
        }
      } catch (_) {}
    }
    for (var j=0; j<rows.length; j++) {
      var row=rows[j];
      if (row.kind !== "object") continue;
      objects++;
      if (!issuer) continue;
      var item=projected[row.location], identity=readItemIdentity(item);
      row.uuid=identity.uuid;
      row.identity_status=identity.identity_status;
      if (!row.uuid) {
        row.object_reference_status="IDENTITY_UNAVAILABLE_OR_NOT_FOUND";
        continue;
      }
      if (identity.identity_status === "LEGACY") {
        if (!legacyLookup) legacyLookup=makeReadIdentityLookup(doc,params.scan_limit || 2000,null,true);
        var resolved=legacyLookup.fromIndex(row.uuid);
        if (!resolved.item || !dpmSameDocument(resolved.item,item)) {
          row.object_reference_status=resolved.code || "OBJECT_REFERENCE_IDENTITY_CONFLICT";
          continue;
        }
      }
      var issued=dpmIssueObjectReference(slot,item,row,issuer.candidates[j]);
      if (issued.handle) {
        row.object_reference=issued.handle;
        row.object_reference_status="ISSUED";
      } else row.object_reference_status=issued.code;
    }
    result.objects=rows; result.returned_object_count=objects;
    delete result.rows;
    writeResultFile(RESULT_PATH,result);
  } else {
    var tree=[], root={};
    layers(doc,0,"",tree,root);
    var status="COMPLETE";
    if (depthLimited) status="TRUNCATED";
    else if (failures) status="PARTIAL";
    writeResultFile(RESULT_PATH,{
      coordinateSystem:coord,layers:tree,returned_count:count,returned_object_count:count,traversed_count:traversed,inspected_object_count:traversed,
      status:status,
      depth_limited:depthLimited,remaining_results:false,next_cursor:null,unread_ranges:unread,unread_range_count:failures
    });
  }
} catch (e) {
  writeResultFile(RESULT_PATH,{error:true,message:"get_document_structure: "+e.message,line:e.line});
}
`;

export function register(server: McpServer): void {
  server.registerTool('get_document_structure', {
    title: 'Get Document Structure',
    description: 'Get tree structure of layers, groups, and objects. Bounded or projected requests return located rows.',
    inputSchema: {
      depth: z.number().optional().describe('Maximum traversal depth (unlimited if omitted)'),
      artboard_index: z.number().optional().describe('Filter by artboard index (0-based integer)'),
      coordinate_system: coordinateSystemSchema,
      ...pageFields,
      uuids: z.array(z.string().min(1)).min(1).max(500).optional().describe('Read only these objects, without descendants.'),
      fields: z.array(z.enum(['uuid', 'name', 'type', 'zIndex', 'bounds', 'visible', 'locked', 'clipped', ...batchBoundsFields, 'object_reference'])).min(1).optional()
        .describe('Object fields in the bounded row response. Selecting geometric_bounds or visible_bounds opts into batch bounds: 1–100 UUIDs (each at most 128 characters), optional uuid/type and scan_limit, no tree filters or paging.'),
      document_target: documentWriteTargetSchema.optional().describe('Active-document constraint for batch bounds only. Use a token or exact path from list_documents.'),
    },
    annotations: READ_ANNOTATIONS,
  }, async (params) => {
    if (params.fields?.includes('object_reference')) {
      if (params.uuids || isBatchBoundsInput(params)) {
        return formatToolResult({ status: 'UNAVAILABLE', code: 'OBJECT_REFERENCE_REQUIRES_DISCOVERY' });
      }
      const issuer = {
        runtime: documentRuntimeKey,
        documentSeed: randomUUID() + '.0',
        candidates: Array.from({ length: params.limit ?? 100 }, () => randomUUID()),
      };
      const referenceJsx = `var __dpmObjectReferenceIssuer=${JSON.stringify(issuer)};
${DOCUMENT_IDENTITY_JSX}
${documentStructureJsx}`;
      return executeReadPage('get_document_structure', referenceJsx, params, true);
    }
    if (isBatchBoundsInput(params)) {
      const issue = validateBatchBoundsOptions(params);
      if (issue) return { isError: true, content: [{ type: 'text', text: issue }] };
      const { uuids, fields, scan_limit, coordinate_system } = params;
      const result = await executeToolJsx(BATCH_BOUNDS_JSX, { uuids, fields, scan_limit, coordinate_system }, { resolveCoordinate: true });
      if (Buffer.byteLength(result.content[0].text, 'utf8') > MAX_BATCH_BOUNDS_TEXT_BYTES) {
        return { isError: true, content: [{ type: 'text', text: 'DPM_BATCH_BOUNDS_RESPONSE_LIMIT: Response exceeds 512 KiB. Split the UUIDs into smaller batches.' }] };
      }
      return result;
    }
    return hasPageOptions(params) || params.uuids || params.fields
      ? executeReadPage('get_document_structure', documentStructureJsx, params, true)
      : executeToolJsx(documentStructureJsx, params, { resolveCoordinate: true });
  });
}
