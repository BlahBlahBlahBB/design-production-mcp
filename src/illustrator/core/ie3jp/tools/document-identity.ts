import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

export const documentRuntimeKey = randomUUID();
const token = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.[0-9]{1,4}$/).describe('Opaque document_token from list_documents.');
const filePath = z.string().min(1).max(4096)
  .refine(path => isAbsolute(path) && !path.includes('\0'), 'Use the exact absolute file_path from list_documents.');

export const documentWriteTargetSchema = z.object({
  document_token: token.optional(),
  file_path: filePath.optional(),
}).strict().refine(target => target.document_token !== undefined || target.file_path !== undefined, 'Provide a document token or exact file path.')
  .describe('Optional active-document constraint. A token binds this opening of the document; a path binds the file location.');

export const switchDocumentSchema = z.object({
  document_token: token.optional(),
  file_path: filePath.optional(),
  name: z.string().min(1).max(1024).optional(),
  index: z.number().int().min(0).optional(),
}).strict();

export const documentTargetTools = ['create_rectangle', 'create_ellipse', 'create_line'] as const;
export const documentTargetMeta = 'dpm.documentTarget';

type Binding = { target: z.infer<typeof documentWriteTargetSchema>; rejected?: string };
const current = new AsyncLocalStorage<Binding>();
export const currentDocumentBinding = () => current.getStore();
export function withDocumentBinding<T>(target: Binding['target'], invoke: () => T): T {
  return current.run({ target }, invoke);
}

export const DOCUMENT_METADATA_JSX = `
function dpmDocumentValue(doc, key) {
  try { return doc ? doc[key] : undefined; } catch (_) { return undefined; }
}
function dpmRawDocumentPath(doc) {
  try { return doc.fullName.fsName || ""; } catch (_) { return ""; }
}
function dpmDocumentColor(doc) {
  var color=dpmDocumentValue(doc,"documentColorSpace");
  if (typeof DocumentColorSpace !== "undefined") {
    if (color === DocumentColorSpace.CMYK) return "CMYK";
    if (color === DocumentColorSpace.RGB) return "RGB";
  }
  return null;
}
`;

export const DOCUMENT_IDENTITY_JSX = `
${DOCUMENT_METADATA_JSX}
function dpmSameDocument(left, right) {
  // Illustrator can throw Error 45 when even comparing a closed Document wrapper.
  try { return !!left && !!right && left === right; } catch (_) { return false; }
}
function dpmBacking(doc) {
  try {
    var file=doc.fullName, folder=doc.path;
    if (file && folder && file.exists && folder.exists && file.parent.fsName === folder.fsName && file.fsName) {
      return {path:file.fsName,status:"VERIFIED_PATH"};
    }
    if ((!file || file.exists === false) && (!folder || folder.exists === false)) {
      return {path:null,status:"NO_BACKING_FILE"};
    }
  } catch (_) {}
  return {path:null,status:"UNAVAILABLE"};
}
function dpmOpenDocumentSlots(create) {
  var g;
  try { g=$.global; } catch (_) { return null; }
  if (!g) return null;
  var slots=g.__dpmOpenDocumentHandlesR4B;
  if (!(slots instanceof Array)) {
    if (!create) return null;
    slots=[]; g.__dpmOpenDocumentHandlesR4B=slots;
  }
  return slots;
}
function dpmSlotMatches(entry, document) {
  // Accessing a host reference in a retained wrapper can itself throw after close.
  try { return dpmSameDocument(entry.doc,document); } catch (_) { return false; }
}
function dpmRememberOpenDocument(doc, backing, runtime, suggested) {
  var slots=dpmOpenDocumentSlots(true);
  if (!slots) return null;
  var now=(new Date()).getTime(), freeIndex=-1;
  for (var i=0; i<slots.length; i++) {
    var entry=slots[i];
    if (entry.revoked || entry.expires <= now) {
      if (freeIndex < 0) freeIndex=i;
      continue;
    }
    if (entry.runtime !== runtime || !dpmSlotMatches(entry,doc)) continue;
    if (entry.path === backing.path && entry.pathStatus === backing.status) return entry;
    entry.revoked=true;
    freeIndex=i;
    break;
  }
  if (freeIndex < 0 && slots.length >= 256) return null;
  var entry={runtime:runtime,doc:doc,token:suggested,path:backing.path,pathStatus:backing.status,expires:now+15*60*1000};
  slots[freeIndex < 0 ? slots.length : freeIndex]=entry;
  return entry;
}
function dpmError(code, message) { return {error:true,code:code,message:code+": "+message}; }
function dpmTokenDocument(token, runtime, documents) {
  var slots=dpmOpenDocumentSlots(false), now=(new Date()).getTime();
  if (slots) for (var i=0; i<slots.length; i++) {
    var entry=slots[i];
    if (entry.runtime !== runtime || entry.token !== token || entry.revoked || entry.expires <= now) continue;
    for (var j=0; j<documents.length; j++) {
      if (!dpmSlotMatches(entry,documents[j])) continue;
      var backing=dpmBacking(documents[j]);
      if (backing.path === entry.path && backing.status === entry.pathStatus) return {doc:documents[j],index:j};
      break;
    }
    entry.revoked=true;
    break;
  }
  return dpmError("DPM_DOCUMENT_TOKEN_STALE","List documents again to obtain a current open-instance token.");
}
function dpmReadOpenedDocuments() {
  var docs=[];
  for (var i=0; i<app.documents.length; i++) docs.push(app.documents[i]);
  return docs;
}
function dpmFindOpenDocument(selector, runtime, documents) {
  var result=null;
  if (selector.document_token) result=dpmTokenDocument(selector.document_token,runtime,documents);
  else {
    if (!selector.file_path && !selector.name) {
      return dpmError("DPM_DOCUMENT_SELECTOR_NEEDS_IDENTITY","Supply a token, exact verified path, or unique name. An index alone is insufficient.");
    }
    for (var i=0; i<documents.length; i++) {
      var value;
      if (selector.file_path) {
        var backing=dpmBacking(documents[i]);
        if (backing.status === "UNAVAILABLE") return dpmError("DPM_DOCUMENT_SELECTOR_UNVERIFIABLE","An open document path could not be verified.");
        value=backing.path;
      } else {
        value=dpmDocumentValue(documents[i],"name");
        if (typeof value !== "string") return dpmError("DPM_DOCUMENT_SELECTOR_UNVERIFIABLE","An open document name could not be verified.");
      }
      if (value !== (selector.file_path || selector.name)) continue;
      if (result) return dpmError("DPM_DOCUMENT_SELECTOR_AMBIGUOUS","Multiple open documents match. Use an open-instance token or exact verified path.");
      result={doc:documents[i],index:i};
    }
    if (!result) return dpmError("DPM_DOCUMENT_NOT_FOUND","No open document matches the selector.");
  }
  if (result.error) return result;
  if ((selector.file_path !== undefined && dpmBacking(result.doc).path !== selector.file_path) ||
      (selector.name !== undefined && dpmDocumentValue(result.doc,"name") !== selector.name) ||
      (selector.index !== undefined && result.index !== selector.index)) {
    return dpmError("DPM_DOCUMENT_SELECTOR_MISMATCH","The auxiliary selector no longer matches the resolved document.");
  }
  return result;
}
function dpmActiveDocumentCheck(target, runtime) {
  try {
    var documents=dpmReadOpenedDocuments();
    if (!documents.length) return dpmError("DPM_DOCUMENT_TARGET_UNAVAILABLE","No active document is available.");
    var resolved=dpmFindOpenDocument(target,runtime,documents);
    if (resolved.error) return resolved;
    if (!dpmSameDocument(app.activeDocument,resolved.doc)) {
      return dpmError("DPM_DOCUMENT_TARGET_MISMATCH","The active document differs from the verified target. No artwork handler ran.");
    }
    return {doc:resolved.doc};
  } catch (_) {
    return dpmError("DPM_DOCUMENT_TARGET_UNAVAILABLE","The active document could not be verified.");
  }
}
`;
