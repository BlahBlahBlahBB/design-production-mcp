import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { executeToolJsx, formatToolResult } from '../tool-executor.js';

export const pageFields = {
  limit: z.number().int().min(1).max(500).optional().describe('Enable bounded results and limit returned rows (default 100 in bounded mode).'),
  scan_limit: z.number().int().min(1).max(10000).optional().describe('Maximum newly inspected rows/DOM positions per page (default 2000). Resumption also rechecks the preceding traversal.'),
  cursor: z.string().min(1).max(8192).optional().describe('Resume with this cursor and the same query options. Requires an unchanged, saved active document.'),
};

const key = randomBytes(32);
const lifetime = 15 * 60_000;
function seal(value: unknown, binding: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(binding);
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(cursor: string, binding: Buffer): unknown {
  const data = Buffer.from(cursor, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(binding);
  decipher.setAuthTag(data.subarray(12, 28));
  const plaintext = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  const token = JSON.parse(plaintext.toString('utf8'));
  if (token.expires <= Date.now()) throw Error('Expired cursor');
  return token.state;
}
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map(k => [k, canonical(o[k])]));
  }
  return v;
}
export function hasPageOptions(params: Record<string, unknown>): boolean {
  return params.limit !== undefined || params.scan_limit !== undefined || params.cursor !== undefined;
}

export async function executeReadPage(
  tool: string, jsx: string, params: Record<string, unknown>, resolveCoordinate = false,
) {
  const { cursor, ...input } = params;
  const query = Buffer.from(JSON.stringify([tool, canonical(input)]));
  let resume: unknown;
  if (cursor !== undefined) {
    try {
      resume = unseal(String(cursor), query);
    } catch {
      return formatToolResult({ status: 'UNAVAILABLE', code: 'INVALID_READ_CURSOR', returned_count: 0,
        remaining_results: null, next_cursor: null, coordinateSystem: null });
    }
  }
  const out = await executeToolJsx(jsx, { ...input, _bounded_read: true, _resume_read: resume }, { resolveCoordinate });
  const value = JSON.parse(out.content[0].text);
  if (value.error && !value.status) Object.assign(value, { status: 'UNAVAILABLE', returned_count: 0,
    remaining_results: null, next_cursor: null, coordinateSystem: input.coordinate_system ?? null });
  if (value._checkpoint) value.next_cursor = seal({ expires: Date.now() + lifetime, state: value._checkpoint }, query);
  delete value._checkpoint;
  return formatToolResult(value);
}

/** Shared ES3 traversal accounting. Locators are page-relative structural positions, never object IDs. */
export const READ_PAGE_JSX = `
function dpmHasField(fields, wanted) {
  for (var k=0; k<fields.length; k++) if (fields[k] === wanted) return true;
  return false;
}
function dpmReadPage(doc, params, coord) {
  var old = params._resume_read, offset = old ? old.offset : 0;
  var rows = [], failures = [], position = 0, inspectedObjects = 0, hash = 5381, check = 0, anchor = null, stopped = false;
  var depthLimited = false, issues = 0, unavailable = false, matchedAnchor = !old;
  var bounded=params._bounded_read === true;
  var limit=params.limit || 100, budget=params.scan_limit || 2000, replayLimit=10000;
  function stamp() {
    try {
      if (!doc.saved) return null;
      var f = doc.fullName;
      if (!f.exists || !f.modified || typeof f.length !== "number") return null;
      return [f.fsName, f.modified.getTime(), f.length, doc.layers.length, doc.artboards.length, doc.pageItems.length, coord,
        params.artboard_index === undefined ? doc.artboards.getActiveArtboardIndex() : params.artboard_index];
    } catch (_) { return null; }
  }
  function feed(s) {
    for (var j=0; j<s.length; j++) {
      var c=s.charCodeAt(j);
      hash=((hash*33)^c)>>>0;
      check=((check*65599)+c)>>>0;
    }
  }
  var signature = bounded ? jsonStringify(stamp()) : "null";
  if (old && (signature === "null" || old.document !== signature)) unavailable = true;

  function issue(path, code) {
    issues++;
    if (failures.length < 64) failures.push({ location: path, code: code });
    if (bounded) feed(jsonStringify([path, code]));
  }
  function visit(path, read, anchorIdentity, objectSlot) {
    if (stopped || unavailable) return false;
    var index=position, identity=null;
    if (bounded) {
      try { if (anchorIdentity) identity=anchorIdentity(); } catch (_) {}
    }
    if ((old && index === offset) || (bounded && index >= offset && (rows.length >= limit || index-offset >= budget))) {
      var nextAnchor=jsonStringify([path,identity]);
      if (old && index === offset) {
        if (old.anchor !== nextAnchor || old.hash !== hash || old.check !== check) {
          unavailable=true; return false;
        }
        matchedAnchor=true;
      }
      if (bounded && (rows.length >= limit || index-offset >= budget)) {
        anchor=nextAnchor; stopped=true; return false;
      }
    }
    position++;
    if (objectSlot) inspectedObjects++;
    var value=null;
    try { value=read(); } catch (_) { issue(path,"OBJECT_READ_FAILED"); }
    if (bounded) feed(jsonStringify([path,identity,value]));
    if (index >= offset && value !== null) rows.push(value);
    return true;
  }
  function result() {
    if (!matchedAnchor || (signature !== "null" && jsonStringify(stamp()) !== signature)) unavailable=true;
    var hasMore=unavailable ? null : stopped;
    var status="COMPLETE";
    if (unavailable) status="UNAVAILABLE";
    else if (stopped || depthLimited) status="TRUNCATED";
    else if (issues) status="PARTIAL";
    var out = {
      status: status,
      rows: unavailable ? [] : rows, returned_count: unavailable ? 0 : rows.length,
      remaining_results: hasMore, depth_limited: depthLimited,
      next_cursor: null, unread_ranges: failures, unread_range_count: issues, traversed_count: position,
      inspected_object_count: inspectedObjects, replayed_count: Math.min(position,offset), coordinateSystem: coord
    };
    if (unavailable) out.code="STALE_READ_CURSOR";
    if (bounded) out.consistency="saved_file_and_traversal_prefix_checked_no_snapshot";
    if (!unavailable && stopped) {
      if (signature === "null") out.continuation_unavailable="DOCUMENT_MUST_BE_SAVED";
      else if (position > replayLimit) out.continuation_unavailable="CONTINUATION_REVALIDATION_LIMIT";
      else out._checkpoint={offset:position,hash:hash,check:check,anchor:anchor,document:signature};
    }
    return out;
  }
  return { visit:visit, issue:issue, depth:function(){depthLimited=true;}, result:result,
    active:function(){return !stopped&&!unavailable;} };
}
`;

/** Walk structural positions once; some Illustrator collections expose descendants as well as direct children. */
export const READ_TREE_JSX = `
function dpmWalkReadTree(doc, page, options) {
  function items(container, parentPath, depth) {
    var collection, count;
    try { collection=container.pageItems; count=collection.length; }
    catch (_) { page.issue(parentPath,"ITEM_COLLECTION_UNAVAILABLE"); return; }
    for (var i=0; i<count && page.active(); i++) {
      var path=parentPath+"/items/"+i, item=null, direct=false, type=null;
      if (!page.visit(path,function() {
        item=collection[i];
        if (item.parent !== container) return null;
        direct=true;
        type=getItemType(item);
        return options.item(item,type,path,parentPath,depth);
      },function(){ return readItemIdentity(collection[i]).uuid; },true)) break;
      if (!direct || type !== "group" || !options.descendGroups) continue;
      if (depth+1 < options.depth) items(item,path,depth+1);
      else try { if (item.pageItems.length > 0) page.depth(); }
      catch (_) { page.issue(path,"ITEM_COLLECTION_UNAVAILABLE"); }
    }
  }
  function layers(container, parentPath, depth) {
    var collection, count;
    try { collection=container.layers; count=collection.length; }
    catch (_) { page.issue(parentPath,"LAYER_COLLECTION_UNAVAILABLE"); return; }
    for (var i=0; i<count && page.active(); i++) {
      var layer=null, path=parentPath+"/layers/"+i;
      if (!page.visit(path,function() {
        layer=collection[i];
        return options.layer ? options.layer(layer,path,parentPath,depth) : null;
      },function(){ return collection[i].name; })) break;
      if (!layer) continue;
      if (depth < options.depth) {
        items(layer,path,depth);
        if (depth+1 <= options.depth && page.active()) layers(layer,path,depth+1);
      } else try { if (layer.pageItems.length > 0 || layer.layers.length > 0) page.depth(); }
      catch (_) { page.issue(path,"LAYER_CONTENTS_UNAVAILABLE"); }
    }
  }
  layers(doc,"",0);
}
`;
