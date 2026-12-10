// The legacy exporter may overwrite a named path. Give it a new private
// sibling directory; only publish a verified new file, using an exclusive link.
import { constants as fs } from 'node:fs';
import { link, lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, basename, extname } from 'node:path';
import { nativeDispatchesReturned } from '../executor/native-receipts.js';

type Content = {type:string;text?:string;[key:string]:unknown};
function check(ok:unknown):asserts ok {
  if (!ok) throw new Error('PRODUCT_EXPORT_UNVERIFIED');
}

export async function runProductExport(tool:'export'|'export_pdf', input:Record<string,unknown>,
    dispatch:(args:Record<string,unknown>)=>Promise<unknown>):Promise<unknown> {
  const path=input.output_path;
  const format=tool==='export'?'png':'pdf';
  check(typeof path==='string' && extname(path).toLowerCase()==='.'+format);
  const parent=dirname(path);
  check(await realpath(parent)===parent);
  const stage=await mkdtemp(join(parent,'.dpm-export-'));
  const temp=join(stage,basename(path));
  let published=false;
  try {
    const result=await dispatch({...input,output_path:temp}) as {isError?:boolean;content?:Content[]};
    const first=result?.content?.[0];
    check(nativeDispatchesReturned() && !result?.isError && first?.type==='text' && typeof first.text==='string');
    const info=JSON.parse(first.text);
    check(info.success===true && !info.error && info.output_path===temp);
    const handle=await open(temp,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
    let bytes=0;
    let sha256='';
    try {
      const stat=await handle.stat();
      check(stat.isFile() && stat.nlink===1 && stat.size>=24);
      const head=Buffer.alloc(24), tail=Buffer.alloc(Math.min(stat.size,1024));
      await handle.read(head,0,head.length,0);
      await handle.read(tail,0,tail.length,stat.size-tail.length);
      if (format==='png') {
        check(head.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && head.toString('ascii',12,16)==='IHDR'
          && head.readUInt32BE(16)>0 && head.readUInt32BE(20)>0 && tail.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex')));
      } else {
        check(head.toString('ascii',0,5)==='%PDF-' && /%%EOF\s*$/.test(tail.toString('latin1')));
      }
      const hash=createHash('sha256');
      for await (const chunk of handle.createReadStream({autoClose:false,start:0})) { hash.update(chunk); bytes+=chunk.length; }
      check(bytes===stat.size && await realpath(parent)===parent);
      const current=await lstat(temp);
      check(current.ino===stat.ino && current.dev===stat.dev && current.size===stat.size);
      sha256=hash.digest('hex');
      await link(temp,path); // EEXIST preserves any intervening user-created output.
      published=true;
    } finally { await handle.close(); }
    const content=[{...first,text:JSON.stringify({...info,output_path:path})},...result.content!.slice(1)];
    // Illustrator's PDF saveAs rebinds the open Document to temp. Keep that
    // hard link alive; the visible name and the active document share the file.
    const productExport={path,format,bytes,sha256,...(format==='pdf'?{activeDocumentPath:temp}:{})};
    return {content,isError:false,structuredContent:{productExport}};
  } finally {
    // Unconfirmed executions can still be writing. Preserve their staging path.
    if (published && format==='png') {
      await unlink(temp).catch(()=>{});
      await rmdir(stage).catch(()=>{});
    }
  }
}
