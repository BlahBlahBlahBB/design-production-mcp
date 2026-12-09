import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsx } from '../../executor/jsx-runner.js';
import { EXPLICIT_BOUNDS_JSX } from '../geometry.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';
import { coordinateSystemSchema } from '../session.js';
import { formatToolResult } from '../tool-executor.js';
import { allocatePreviewDirectory } from './preview-files.js';
import { maxNativePixels, maxNativeSide, maxOutputBytes, maxPreviewPixels, maxPreviewSide, readPreviewPng } from './preview-png.js';

const maxObjects = 32;

export const capturePreviewSchema = z.object({
  mode: z.enum(['artboard', 'region', 'objects', 'selection'])
    .describe('Render the artboard, explicit rectangle, union of object visible bounds, or current selection bounds. Other artwork inside the crop remains visible.'),
  artboard_index: z.number().int().min(0).optional()
    .describe('0-based artboard. Defaults to the active artboard without switching it. For other modes this sets the artboard-web coordinate origin only.'),
  coordinate_system: coordinateSystemSchema.describe('Point coordinates. Defaults to document (Y up). Artboard-web is relative to the reference artboard top-left (Y down).'),
  region: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
    .optional().describe('Required only for region. x/y denote the top-left; width and height extend right and down.'),
  uuids: z.array(z.string().min(1).max(128)).min(1).max(maxObjects).optional()
    .describe('Required only for objects. The crop follows the union of visible bounds, including strokes.'),
  max_dimension: z.number().int().min(16).max(maxPreviewSide).optional()
    .describe('Maximum width or height in delivered pixels, default 1024.'),
  max_pixels: z.number().int().min(256).max(maxPreviewPixels).optional()
    .describe('Maximum total delivered pixels, default 1048576. An independent native capture limit also applies.'),
  transparency: z.boolean().optional().describe('Preserve transparent background, default true. False requests a white matte.'),
}).strict();

export const capturePreviewJsx = `
${EXPLICIT_BOUNDS_JSX}
function previewError(code, message) { return {render_status:"UNAVAILABLE",code:code,message:message}; }
function previewBounds(bounds) {
  try {
    var rect=dpmNormalizeBounds(bounds);
    if (rect.width > 0 && rect.height > 0 && Math.max(Math.abs(rect.left),Math.abs(rect.top),Math.abs(rect.right),Math.abs(rect.bottom)) <= 10000000) return rect;
  } catch (_) {}
  return null;
}
function paintPreview(params, doc) {
  if (typeof CoordinateSystem !== "undefined" && app.coordinateSystem !== CoordinateSystem.DOCUMENTCOORDINATESYSTEM) {
    return previewError("PREVIEW_NATIVE_COORDINATE_CONTEXT","The native coordinate context is not document-global.");
  }
  if (typeof doc.scaleFactor === "number" && doc.scaleFactor !== 1) {
    return previewError("PREVIEW_NATIVE_SCALE_UNSUPPORTED","The current native canvas scale is not supported for preview.");
  }
  var index=params.artboard_index;
  if (index === undefined) index=doc.artboards.getActiveArtboardIndex();
  if (index < 0 || index >= doc.artboards.length) return previewError("PREVIEW_ARTBOARD_OUT_OF_RANGE","Artboard index out of range.");
  var board=doc.artboards[index].artboardRect;
  var coord=params.coordinate_system || "document", rect, count=0, identities=[];
  if (params.mode === "artboard") rect=previewBounds(board);
  else if (params.mode === "region") {
    var r=params.region;
    var topLeft=webToAiPoint(r.x,r.y,coord,board);
    rect=previewBounds([topLeft[0],topLeft[1],topLeft[0]+r.width,topLeft[1]-r.height]);
  } else {
    var items=[];
    if (params.mode === "objects") {
      var lookup=makeReadIdentityLookup(doc,10000), unique={};
      for (var i=0; i<params.uuids.length; i++) {
        var uuid=params.uuids[i];
        if (unique["$"+uuid]) continue;
        unique["$"+uuid]=true;
        var resolved=lookup(uuid);
        if (!resolved.item) return previewError(resolved.code || "PREVIEW_UUID_UNAVAILABLE","An object UUID could not be resolved uniquely.");
        items.push(resolved.item);
      }
    } else {
      var selection=doc.selection;
      if (!selection || !selection.length) return previewError("PREVIEW_SELECTION_EMPTY","Select artwork first.");
      if (selection.length > ${maxObjects}) return previewError("PREVIEW_SELECTION_LIMIT","The selection contains too many objects.");
      for (var i=0; i<selection.length; i++) items.push(selection[i]);
    }
    var nativeTargets={};
    for (var i=0; i<items.length; i++) {
      var identity=readItemIdentity(items[i]);
      if (params.mode === "objects" && identity.identity_status === "NATIVE") {
        if (nativeTargets["$"+identity.uuid]) continue;
        nativeTargets["$"+identity.uuid]=true;
      }
      var b=null;
      try { b=previewBounds(items[i].visibleBounds); } catch (_) {}
      if (!b) return previewError("PREVIEW_OBJECT_BOUNDS_UNAVAILABLE","A target lacks a readable positive visible bounds rectangle.");
      if (!rect) rect=b;
      else rect=previewBounds([Math.min(b.left,rect.left),Math.max(b.top,rect.top),Math.max(b.right,rect.right),Math.min(b.bottom,rect.bottom)]);
      identities.push(identity);
    }
    count=identities.length;
  }
  if (!rect) return previewError("PREVIEW_CLIP_INVALID","A finite, positive clipping rectangle is required.");
  var longest=Math.max(rect.width,rect.height);
  var ppi=Math.max(72,Math.min(144,72*params.max_dimension/longest,72*Math.sqrt(params.max_pixels/(rect.width*rect.height))));
  // Native rasterization has a 72 PPI floor. Check native allocation before invoking it.
  var nativeWidth=Math.ceil(rect.width*ppi/72)+2, nativeHeight=Math.ceil(rect.height*ppi/72)+2;
  if (nativeWidth > ${maxNativeSide} || nativeHeight > ${maxNativeSide} || nativeWidth*nativeHeight > ${maxNativePixels}) {
    return previewError("PREVIEW_NATIVE_PIXEL_LIMIT","The native crop exceeds the preview raster budget. Request a smaller region.");
  }
  var destination=new File(params._previewPath);
  if (destination.exists || !destination.parent.exists) return previewError("PREVIEW_TEMP_FILE_UNAVAILABLE","The private destination is unavailable.");
  var options=new ImageCaptureOptions();
  options.antiAliasing=true;
  options.resolution=ppi;
  options.transparency=params.transparency;
  options.matte=!params.transparency;
  var clip=[rect.left,rect.top,rect.right,rect.bottom];
  var start=(new Date()).getTime();
  doc.imageCapture(destination,clip,options);
  var renderMs=(new Date()).getTime()-start;
  if (!destination.exists) return previewError("PREVIEW_NATIVE_FILE_MISSING","The renderer did not publish a PNG.");
  var x=rect.left,y=rect.top;
  if (coord === "artboard-web") { x-=board[0]; y=board[1]-y; }
  var color="unknown";
  if (doc.documentColorSpace === DocumentColorSpace.RGB) color="RGB";
  else if (doc.documentColorSpace === DocumentColorSpace.CMYK) color="CMYK";
  return {
    render_status:"RENDERED",mode:params.mode,artboard_index:index,coordinate_system:coord,
    clip_region:{x:x,y:y,width:rect.width,height:rect.height},clip_document_bounds:clip,
    target_object_count:count,object_identities:identities,object_isolation:false,
    background:params.transparency?"transparent":"white_matte",source_document_color_space:color,
    native_resolution_ppi:ppi,render_ms:renderMs
  };
}
var result;
try {
  var preflight=preflightChecks();
  result=preflight ? previewError("PREVIEW_DOCUMENT_UNAVAILABLE",preflight.message) :
    paintPreview(readParamsFile(PARAMS_PATH),app.activeDocument);
} catch (error) {
  result=previewError("PREVIEW_NATIVE_RENDER_FAILED","Illustrator could not render the requested crop.");
  if (typeof error.number === "number") result.native_error_number=error.number;
}
writeResultFile(RESULT_PATH,result);
`;

function unavailable(code: string, message: string) {
  return { isError: true, ...formatToolResult({ render_status: 'UNAVAILABLE', code, message }) };
}

export function register(server: McpServer): void {
  server.registerTool('capture_preview', {
    title: 'Capture Visual Preview',
    description: 'Capture a bounded PNG from the current Illustrator document for visual review. Supports artboards, region crops, object bounds, and selection bounds. Bounds captures include all rendered artwork in the crop, including overlapping non-target objects.',
    inputSchema: capturePreviewSchema,
    annotations: READ_ANNOTATIONS,
  }, async (params, context) => {
    if ((params.mode === 'region') !== Boolean(params.region) || (params.mode === 'objects') !== Boolean(params.uuids)) {
      return unavailable('PREVIEW_TARGET_MISMATCH', 'Supply region only in region mode and uuids only in objects mode.');
    }
    let directory: string;
    try {
      directory = await allocatePreviewDirectory();
    } catch {
      return unavailable('PREVIEW_SCRATCH_UNAVAILABLE', 'The private preview directory or quota is unavailable.');
    }
    try {
      const path = join(directory, randomUUID() + '.png');
      const side = params.max_dimension ?? 1024;
      const pixels = params.max_pixels ?? maxPreviewPixels;
      let native;
      try {
        native = await executeJsx(capturePreviewJsx, {
          ...params, max_dimension: side, max_pixels: pixels, transparency: params.transparency ?? true, _previewPath: path,
        }, { activate: false });
      } catch {
        return unavailable('PREVIEW_EXECUTION_UNAVAILABLE', 'The native renderer did not return a verified result.');
      }
      if (native.render_status !== 'RENDERED') return { isError: true, ...formatToolResult(native) };
      if (context.signal.aborted) return unavailable('PREVIEW_CANCELLED', 'The preview request was cancelled.');
      let image;
      try {
        image = await readPreviewPng(path, side, pixels);
      } catch (error) {
        const code = error instanceof Error && /^PREVIEW_[A-Z_]+$/.test(error.message) ? error.message : 'PREVIEW_FILE_UNAVAILABLE';
        return unavailable(code, 'The native preview did not pass file, image, or output limit verification.');
      }
      const metadata = {
        ...native, render_status: 'COMPLETE', format: 'png',
        width: image.width, height: image.height, image_bytes: image.buffer.length,
        native_width: image.nativeWidth, native_height: image.nativeHeight, native_image_bytes: image.nativeBytes,
        downsampled: image.downsampled, has_alpha_channel: image.hasAlpha,
        limits: { max_dimension: side, max_pixels: pixels, max_image_bytes: maxOutputBytes },
        limitations: [
          'Region rendering includes all visible artwork inside the crop.',
          'Visible bounds are Illustrator-provided bounds and can include unclipped extents.',
          'The preview is for visual review and has no production export color guarantee.',
          ...(image.downsampled ? ['The PNG was reduced from the native raster; production metadata is not preserved.'] : []),
        ],
      };
      return {
        content: [
          ...formatToolResult(metadata).content,
          { type: 'image' as const, mimeType: 'image/png', data: image.buffer.toString('base64') },
        ],
      };
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}
