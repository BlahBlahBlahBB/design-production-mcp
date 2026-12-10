// The host constructs this one-start plan from a native file chooser.
// Never deserialize a plan from MCP arguments, headers or session metadata.
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, extname, normalize } from 'node:path';
import { z } from 'zod';

const planSchema = z.object({
  masterPath: z.string(), workPath: z.string(),
  firstRunApproved: z.literal(true).optional(),
  edit: z.object({uuid:z.string().min(1).max(128), opacity:z.number().min(0).max(100)}).strict().optional(),
  pngPath: z.string().optional(), pdfPath: z.string().optional(),
}).strict();

export interface ProductOperatorScope {
  readonly masterPath: string;
  readonly workPath: string;
  readonly recoveryIdentity: string;
  /** Native UI explicit first-run acknowledgement; not a statement of historical quiescence. */
  readonly firstRunApproved: boolean;
  bindVerifiedCopy():void;
  authorize(toolName:string, input:unknown):boolean;
}

function assertPath(path:string, extension:string) {
  if (!path.startsWith('/') || normalize(path)!==path || /[\x00-\x1f]/.test(path)
      || extname(path).toLowerCase()!==extension || realpathSync(dirname(path))!==dirname(path))
    throw new Error('PRODUCT_INVALID_OPERATOR_PATH');
}

function missing(path:string):boolean {
  try { lstatSync(path); return false; }
  catch (e) { if ((e as NodeJS.ErrnoException).code==='ENOENT') return true; throw e; }
}

function matches(value:unknown, expected:Record<string,unknown>):boolean {
  if (!value || typeof value!=='object' || Array.isArray(value)) return false;
  const actual=value as Record<string,unknown>;
  return Object.keys(actual).every(k=>Object.hasOwn(expected,k))
    && Object.entries(expected).every(([k,v])=>typeof v==='object' && v!==null
        ? matches(actual[k],v as Record<string,unknown>) : actual[k]===v);
}

const unusedScopes = new WeakSet<ProductOperatorScope>();

/** The listener may start only with a newly validated, unclaimed host plan. */
export function claimProductOperatorScope(scope: ProductOperatorScope | undefined): void {
  if (!scope) throw new Error('PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED');
  if (!unusedScopes.delete(scope)) throw new Error('PRODUCT_INVALID_OR_EXPIRED_OPERATOR_SCOPE');
}

export function productOperatorScope(raw:unknown):ProductOperatorScope {
  const plan=planSchema.parse(raw);
  const {masterPath,workPath,edit,pngPath,pdfPath,firstRunApproved}=plan;
  const paths: [string,string][]=[[masterPath,'.ai'],[workPath,'.ai']];
  if (pngPath !== undefined) paths.push([pngPath,'.png']);
  if (pdfPath !== undefined) paths.push([pdfPath,'.pdf']);
  for (const [path,ext] of paths) assertPath(path,ext);
  if (new Set(paths.map(([p])=>p.toLowerCase())).size!==paths.length
      || !paths.slice(1).every(([p])=>missing(p))) throw new Error('PRODUCT_TARGET_ALREADY_EXISTS');
  const master=lstatSync(masterPath,{bigint:true});
  if (!master.isFile()) throw new Error('PRODUCT_MASTER_NOT_REGULAR');
  let verifiedCopy: {dev:bigint;ino:bigint}|undefined;
  function copyFileIdentity() {
    const st=lstatSync(workPath,{bigint:true});
    if (!st.isFile() || st.nlink!==1n || (st.dev===master.dev && st.ino===master.ino))
      throw new Error('PRODUCT_WORK_FILE_ALIAS');
    return st;
  }
  const scope = Object.freeze({masterPath,workPath,firstRunApproved:firstRunApproved === true,
    get recoveryIdentity() {
      return createHash('sha256').update(JSON.stringify([
        masterPath, workPath, String(master.dev), String(master.ino), String(master.size), String(master.mtimeNs),
        verifiedCopy ? [String(verifiedCopy.dev), String(verifiedCopy.ino)] : null,
      ])).digest('hex');
    },
    bindVerifiedCopy() {
    const st=copyFileIdentity();
    verifiedCopy={dev:st.dev,ino:st.ino};
  }, authorize(tool:string, input:unknown) {
    const now=lstatSync(masterPath,{bigint:true});
    if (!now.isFile() || master.dev!==now.dev || master.ino!==now.ino
        || master.size!==now.size || master.mtimeNs!==now.mtimeNs) return false;
    for (const [path,ext] of paths) assertPath(path,ext);
    if (['modify_object','dpm_save_work_copy','export','export_pdf'].includes(tool)) {
      const st=copyFileIdentity();
      if (!verifiedCopy || st.dev!==verifiedCopy.dev || st.ino!==verifiedCopy.ino) return false;
    }
    let ok=false;
    if (tool==='dpm_save_work_copy' && edit) {
      const parsed=z.object({sessionId:z.string().uuid()}).strict().safeParse(input);
      ok=parsed.success; // Registry separately matches this transport's actual issued session.
    }
    if (tool==='get_document_info') ok=matches(input,{}) || matches(input,{coordinate_system:'document'});
    if (tool==='create_work_copy') ok=missing(workPath) && matches(input,{masterPath,workPath});
    if (tool==='modify_object' && edit) {
      const fields={uuid:edit.uuid,coordinate_system:'document'};
      ok=matches(input,{...fields,properties:{opacity:edit.opacity,rotation_mode:'delta'}})
        || matches(input,{...fields,properties:{opacity:edit.opacity}});
    }
    if (tool==='export' && pngPath) {
      const args={format:'png',target:'artboard:0',output_path:pngPath};
      ok=missing(pngPath) && (matches(input,args) || matches(input,{...args,scale:1}));
    }
    if (tool==='export_pdf' && pdfPath) ok=missing(pdfPath) && matches(input,{output_path:pdfPath});
    return ok;
  }});
  unusedScopes.add(scope);
  return scope;
}
