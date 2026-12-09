import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DOCUMENT_IDENTITY_JSX, documentRuntimeKey } from '../document-identity.js';
import { READ_ANNOTATIONS } from '../modify/shared.js';
import { executeToolJsx } from '../tool-executor.js';

export const listDocumentsJsx = `
${DOCUMENT_IDENTITY_JSX}
var payload;
try {
  var version=checkIllustratorVersion();
  if (version) {
    __dpmPreflight=version;
    payload=version;
  } else {
    var params=readParamsFile(PARAMS_PATH), docs=dpmReadOpenedDocuments(), active=null;
    try { if (docs.length) active=app.activeDocument; } catch (_) {}
    var rows=[], activeIndex=null;
    for (var i=0; i<docs.length; i++) {
      var d=docs[i], backing=dpmBacking(d), saved=dpmDocumentValue(d,"saved");
      var handle=null;
      try { handle=dpmRememberOpenDocument(d,backing,params.runtime,params.seed+"."+i); } catch (_) {}
      var isActive=dpmSameDocument(d,active);
      if (isActive) activeIndex=i;
      var artboards=dpmDocumentValue(d,"artboards"), count=dpmDocumentValue(artboards,"length");
      rows.push({
        index:i,name:dpmDocumentValue(d,"name"),is_active:isActive,file_path:backing.path,file_path_status:backing.status,
        has_unsaved_changes:typeof saved === "boolean" ? !saved : null,color_mode:dpmDocumentColor(d),
        artboard_count:typeof count === "number" ? count : null,document_token:handle ? handle.token : null,
        document_token_expires_at_ms:handle ? handle.expires : null,
        document_identity:handle ? "OPEN_INSTANCE" : "UNAVAILABLE"
      });
    }
    var activeStatus="VERIFIED";
    if (!rows.length) activeStatus="NO_OPEN_DOCUMENT";
    else if (activeIndex === null) activeStatus="UNAVAILABLE";
    payload={document_count:rows.length,active_index:activeIndex,active_status:activeStatus,
      active_document:activeIndex === null ? null : rows[activeIndex],documents:rows,
      identity_scope:"open Illustrator instance and issuing Runtime; tokens expire and are invalidated by close, reopen, or backing path changes"};
  }
} catch (_) { payload=dpmError("DPM_DOCUMENT_LIST_UNAVAILABLE","Open documents could not be enumerated."); }
writeResultFile(RESULT_PATH,payload);
`;

export function register(server: McpServer): void {
  server.registerTool('list_documents', {
    title: 'List Open Illustrator Documents',
    description: 'List open documents without activating them. A verified file_path selects a location; document_token refers to this opening in the issuing Runtime. Index and name are current observations. For guarded artwork writes, pass document_target to create_rectangle, create_ellipse or create_line.',
    annotations: READ_ANNOTATIONS,
  }, async () => executeToolJsx(listDocumentsJsx, {
    runtime: documentRuntimeKey, seed: randomUUID(),
  }));
}
