import type { NativeReceipt } from '../executor/native-receipts.js';
/** Only an audited synchronous document-info read on the named QA asset can
 * satisfy this QA contract. A successful JSON value alone is never evidence. */
export function qaReadContract(tool:string, result:unknown, receipts:readonly NativeReceipt[]):boolean {
  if(tool!=='get_document_info' || receipts.length<1) return false;
  if(!result || typeof result!=='object') return false;
  const response=result as { isError?: unknown; content?: unknown };
  if(response.isError || !Array.isArray(response.content) || response.content.length!==1) return false;
  const item=response.content[0] as {type?:unknown;text?:unknown};
  if(item?.type!=='text' || typeof item.text!=='string') return false;
  try {const data=JSON.parse(item.text) as {error?:unknown;fileName?:unknown;filePath?:unknown};return !data.error && data.fileName==='DPM-QA-ReadOnly.ai' && typeof process.env.DPM_QA_READONLY_DOCUMENT === 'string' && process.env.DPM_QA_READONLY_DOCUMENT.startsWith('/') && data.filePath===process.env.DPM_QA_READONLY_DOCUMENT;}
  catch {return false;}
}
