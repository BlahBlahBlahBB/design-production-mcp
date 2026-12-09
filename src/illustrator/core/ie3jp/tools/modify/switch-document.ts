import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DOCUMENT_IDENTITY_JSX, documentRuntimeKey, switchDocumentSchema } from '../document-identity.js';
import { invalidateAutoDetectCache } from '../session.js';
import { executeJsx } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { WRITE_ANNOTATIONS } from './shared.js';

export const switchDocumentJsx = `
${DOCUMENT_IDENTITY_JSX}
function switchDocument(params) {
  var docs=dpmReadOpenedDocuments();
  var target=dpmFindOpenDocument(params.selector,params.runtime,docs);
  if (target.error) {
    __dpmPreflight=target;
    return target;
  }
  var already=dpmSameDocument(app.activeDocument,target.doc);
  if (!already) target.doc.activate();
  var readback=app.activeDocument;
  if (!dpmSameDocument(readback,target.doc)) return dpmError("DPM_DOCUMENT_SWITCH_UNCONFIRMED","The activation result could not be verified.");
  var backing=dpmBacking(readback);
  if (params.selector.file_path !== undefined && backing.path !== params.selector.file_path) {
    return dpmError("DPM_DOCUMENT_SWITCH_UNCONFIRMED","The backing path changed during activation.");
  }
  var index=null, current=dpmReadOpenedDocuments();
  if (params.selector.document_token && dpmTokenDocument(params.selector.document_token,params.runtime,current).error) {
    return dpmError("DPM_DOCUMENT_SWITCH_UNCONFIRMED","The open-instance token ceased to match during activation.");
  }
  for (var i=0; i<current.length; i++) if (dpmSameDocument(current[i],readback)) { index=i; break; }
  if (index === null) return dpmError("DPM_DOCUMENT_SWITCH_UNCONFIRMED","The active document was not found during verification.");
  return {switch_status:already ? "ALREADY_ACTIVE" : "SWITCHED",
    active_document:{index:index,name:dpmDocumentValue(readback,"name"),file_path:backing.path,file_path_status:backing.status}};
}
var payload;
try {
  var version=checkIllustratorVersion();
  if (version) { __dpmPreflight=version; payload=version; }
  else payload=switchDocument(readParamsFile(PARAMS_PATH));
} catch (_) { payload=dpmError("DPM_DOCUMENT_SWITCH_UNCONFIRMED","The activation result could not be verified."); }
writeResultFile(RESULT_PATH,payload);
`;

export function register(server: McpServer): void {
  server.registerTool('switch_document', {
    title: 'Switch Active Illustrator Document',
    description: 'Explicitly activate an open document and verify the active document after switching. Prefer its document_token or exact verified file_path. A unique name can select the current match. An index only cross-checks another selector. This operation does not save or close documents.',
    inputSchema: switchDocumentSchema,
    annotations: WRITE_ANNOTATIONS,
  }, async (selector) => {
    const result = await executeJsx(switchDocumentJsx, { selector, runtime: documentRuntimeKey }, { business: true });
    if (result.switch_status === 'SWITCHED') invalidateAutoDetectCache();
    return formatToolResult(result);
  });
}
