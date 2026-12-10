// Attach the trusted document identity to the EXISTING script in the same
// Illustrator execution. Switching active documents between requests is normal.
import { AsyncLocalStorage } from 'node:async_hooks';
interface BoundDocument { workPath:string; nonce?:string; objectUuid?:string }
const binding=new AsyncLocalStorage<BoundDocument>();
export function withProductDocument<T>(doc:BoundDocument, invoke:()=>Promise<T>):Promise<T> {
  if (doc.objectUuid && !doc.nonce) throw new Error('PRODUCT_WORK_COPY_BINDING_REQUIRED');
  return binding.run(doc,invoke);
}
export function productDocumentAssertion():string {
  const doc=binding.getStore();
  if (!doc) return '';
  const nonce=JSON.stringify(doc.nonce ?? null);
  const uuid=JSON.stringify(doc.objectUuid ?? null);
  return `
  (function () {
    var current = app.activeDocument;
    if (!current || current.fullName.fsName !== ${JSON.stringify(doc.workPath)})
      throw new Error("PRODUCT_ACTIVE_DOCUMENT_CHANGED");
    var nonce = ${nonce};
    if (nonce) {
      var records = $.global.__dpmManagedQaBindingsV1;
      var record = records && records[nonce];
      if (!record || record.nonce !== nonce || record.document !== current || record.path !== current.fullName.fsName)
        throw new Error("PRODUCT_WORK_COPY_BINDING_LOST");
    }
    var id = ${uuid};
    if (id) {
      var item = current.getPageItemFromUuid(id);
      if (!item || item.uuid !== id || item !== findItemByUUID(id) || item.locked || item.hidden)
        throw new Error("PRODUCT_OBJECT_IDENTITY_CHANGED");
    }
  })();`;
}
