import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { READ_ANNOTATIONS, COLOR_HELPERS_JSX, TEXT_APPEARANCE_HELPERS_JSX } from '../modify/shared.js';

export const visualAppearanceJsx = `
var preflight = preflightChecks();
if (preflight) writeResultFile(RESULT_PATH, preflight);
else { try { var params = readParamsFile(PARAMS_PATH); ${COLOR_HELPERS_JSX} ${TEXT_APPEARANCE_HELPERS_JSX}
  var results=[], failed=[], limited=[];
  var lookup=makeReadIdentityLookup(app.activeDocument);
  for (var i=0; i<params.uuids.length; i++) {
    var uuid=params.uuids[i], result;
    try {
      var found=lookup(uuid), item=found.item;
      if (!item) {
        result={success:false,uuid:uuid,code:found.code,error:"Object identity could not be resolved."};
      } else {
        var identity=readItemIdentity(item);
        result={success:true,uuid:identity.uuid,identity_status:identity.identity_status,type:item.typename,opacity:item.opacity,hidden:item.hidden,locked:item.locked};
        if (item.typename === "TextFrame") {
          var text=readTextAppearance(item);
          result.fill=text.fill; result.stroke=text.stroke; result.character_count=text.character_count;
          result.fill_mixed=text.fill_mixed; result.stroke_mixed=text.stroke_mixed;
        } else {
          try { result.fill=item.filled ? colorToObject(item.fillColor) : {type:"none"}; }
          catch (_) { result.fill={type:"unknown"}; }
          try { result.stroke=item.stroked ? colorToObject(item.strokeColor) : {type:"none"}; }
          catch (_) { result.stroke={type:"unknown"}; }
        }
        if (result.fill.type === "unknown" || result.stroke.type === "unknown") limited.push({uuid:uuid,code:"APPEARANCE_UNAVAILABLE"});
      }
    } catch (_) { result={success:false,uuid:uuid,code:"OBJECT_READ_FAILED",error:"Object appearance could not be read."}; }
    results.push(result);
    if (!result.success) failed.push(result);
  }
  var status="COMPLETE";
  if (failed.length === results.length) status="UNAVAILABLE";
  else if (failed.length || limited.length) status="PARTIAL";
  writeResultFile(RESULT_PATH,{
    success:failed.length === 0, success_count:results.length-failed.length,
    fail_count:failed.length,failed_objects:failed,results:results,
    status:status,
    unread_ranges:failed.concat(limited)
  });
} catch(e) { writeResultFile(RESULT_PATH, { error: true, message: "Failed to get visual appearance: " + e.message, line: e.line }); } }
`;

export function register(server: McpServer): void {
  server.registerTool('get_visual_appearance', {
    title: 'Get Visual Appearance', description: 'Use only when visual/appearance confirmation is actually needed after a write. Read one or more UUIDs in one batch; do not repeat structural browsing or verification after this call. TextFrame values come from character attributes and explicitly report mixed runs. Returns success_count, fail_count, and failed_objects.',
    inputSchema: { uuids: z.array(z.string()).min(1) }, annotations: READ_ANNOTATIONS,
  }, async (params) => executeToolJsx(visualAppearanceJsx, params));
}
