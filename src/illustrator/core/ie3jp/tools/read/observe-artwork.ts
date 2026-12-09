import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { EXPLICIT_BOUNDS_JSX } from '../geometry.js';
import { executeToolJsx } from '../tool-executor.js';
import { executeReadPage, hasPageOptions, pageFields, READ_PAGE_JSX } from './read-page.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';

/**
 * A bounded, read-only view of direct artwork roots.  PageItem descendants are
 * deliberately deferred: only the Layer tree is recursive in V1.
 */
export const observeArtworkSchema = z.object({
  artboard_index: z.number().int().min(0).optional()
    .describe('Artboard index (0-based). Defaults to the current active artboard without changing it.'),
  ...pageFields,
}).strict();

export const observeArtworkJsx = `
${READ_PAGE_JSX}
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else try {
  var params = readParamsFile(PARAMS_PATH);
  var doc = app.activeDocument;
  ${EXPLICIT_BOUNDS_JSX}

  var artboardIndex = params.artboard_index !== undefined
    ? params.artboard_index
    : doc.artboards.getActiveArtboardIndex();
  if (artboardIndex < 0 || artboardIndex >= doc.artboards.length) {
    writeResultFile(RESULT_PATH, {
      error: true,
      code: 'INVALID_ARTBOARD_INDEX', status: 'UNAVAILABLE', coordinateSystem: 'document', returned_count: 0,
      remaining_results: null, next_cursor: null,
      message: 'Artboard index ' + artboardIndex + ' is out of range (0-' + (doc.artboards.length - 1) + ').'
    });
  } else {
    var selectedArtboard = doc.artboards[artboardIndex];
    var page = dpmReadPage(doc,params,"document");

    function nullableString(value) {
      return typeof value === "string" && value.length > 0 ? value : null;
    }
    function readEffectiveState(item, layers) {
      var visible = item.hidden !== true;
      var locked = item.locked === true;
      for (var i = 0; i < layers.length; i++) {
        if (layers[i].visible === false) visible = false;
        if (layers[i].locked === true) locked = true;
      }
      return { visible: visible, locked: locked };
    }
    function appendDirectRoots(layer, layerPath, layerDepth, ancestorLayers, location) {
      var collection, count, directItemIndex=0;
      try { collection=layer.pageItems; count=collection.length; }
      catch (_) { page.issue(location,"ITEM_COLLECTION_UNAVAILABLE"); return; }
      for (var i=0; i<count && page.active(); i++) {
        if (!page.visit(location+"/items/"+i,function() {
          var item=collection[i];
          if (item.parent !== layer) return null;
          var itemIndex=directItemIndex++;
          var rawBounds=item.geometricBounds;
          if (getArtboardIndexForItem(item,rawBounds) !== artboardIndex) return null;
          var state=readEffectiveState(item,ancestorLayers), identity=readItemIdentity(item);
          return {
            uuid:identity.uuid, identity_status:identity.identity_status,
            type:getItemType(item), name:nullableString(item.name),
            layer_path:layerPath, layer_depth:layerDepth, item_index:itemIndex,
            bounds:dpmNormalizeBounds(rawBounds), visible:state.visible, locked:state.locked,
            selected:item.selected === true
          };
        },function(){ return readItemIdentity(collection[i]).uuid; },true)) break;
      }
    }
    function walkLayers(container, layerPath, layerDepth, ancestorLayers, location) {
      var layers, count;
      try { layers=container.layers; count=layers.length; }
      catch (_) { page.issue(location,"LAYER_COLLECTION_UNAVAILABLE"); return; }
      for (var i=0; i<count && page.active(); i++) {
        var layer=null, name=null, at=location+"/layers/"+i;
        if (!page.visit(at,function() {
          layer=layers[i]; name=nullableString(layer.name);
          return null;
        },function(){ return layers[i].name; })) break;
        if (!layer) continue;
        var path=layerPath.concat([name]), lineage=ancestorLayers.concat([layer]);
        appendDirectRoots(layer,path,layerDepth,lineage,at);
        if (page.active()) walkLayers(layer,path,layerDepth+1,lineage,at);
      }
    }

    walkLayers(doc,[],0,[],"");
    var result=page.result();
    result.artboard={index:artboardIndex,name:nullableString(selectedArtboard.name),bounds:dpmNormalizeBounds(selectedArtboard.artboardRect)};
    result.roots=result.rows;
    result.count=result.returned_count;
    delete result.rows;
    writeResultFile(RESULT_PATH,result);
  }
} catch (error) {
  writeResultFile(RESULT_PATH, {
    error: true,
    code: 'OBSERVE_ARTWORK_FAILED', status: 'UNAVAILABLE', coordinateSystem: 'document', returned_count: 0,
    remaining_results: null, next_cursor: null,
    message: 'observe_artwork failed: ' + error.message,
    line: error.line
  });
}
`;

export function register(server: McpServer): void {
  server.registerTool('observe_artwork', {
    title: 'Observe Artwork',
    description: 'Read a bounded, deterministic inventory of direct PageItem roots on an artboard. Traverses Layers and Sublayers only; never recurses PageItem descendants or writes identifiers, metadata, or Illustrator state.',
    inputSchema: observeArtworkSchema,
    annotations: READ_ANNOTATIONS,
  }, async (params) => hasPageOptions(params)
    ? executeReadPage('observe_artwork', observeArtworkJsx, params)
    : executeToolJsx(observeArtworkJsx, params, { activate: false }));
}
