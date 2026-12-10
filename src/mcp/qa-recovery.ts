import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants as F } from 'node:fs';
import { lstat, open, readdir, link, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { CoreWriteJournal } from '../production/core-write/journal.js';
import { receiptsProveSynchronousReturn, type NativeReceipt } from '../executor/native-receipts.js';

const ps = promisify(execFile);
export const QA_SCOPE = 'delivery02:get_document_info:read-only';
export const QA_MARKER_SHA256 = 'b2a651b3870547b4c2dea65f29bb6af4c8337d55127ca5a53daebf92fe10ba84';
// Exact original v1 bytes, including its operator evidence and BOTH instance bindings.
const GENESIS = '89581667f13619c62a609dd86e7052d4f10ea6537b517280bae0bfff5ef2e892';
const AI = '/Applications/Adobe Illustrator 2026/Adobe Illustrator.app/Contents/MacOS/Adobe Illustrator';
export const QA_DOMAIN = 'illustrator-global-execution-domain-v1';
const stamp = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?:[1-9]|[12]\d|3[01]) \d\d:\d\d:\d\d \d{4}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function need(ok: unknown, reason: string): asserts ok { if (!ok) throw Error(reason); }
type Identity = { pid:number; start:string; executable:string };
function valid(i:Identity) {
  return i && Number.isSafeInteger(i.pid) && i.pid > 0 && typeof i.start==='string' &&
    stamp.test(i.start) && Number.isFinite(Date.parse(i.start)) && i.executable===AI;
}
function same(a:Identity,b:Identity) { return a.pid===b.pid && a.start===b.start && a.executable===b.executable; }

// Null means kernel-confirmed ESRCH only. ps failure, EPERM and malformed output throw.
export async function inspectIllustrator(pid:number):Promise<Omit<Identity,'pid'>|null> {
  need(Number.isSafeInteger(pid) && pid>0,'BAD_PID');
  try { process.kill(pid,0); }
  catch(e) { if ((e as NodeJS.ErrnoException).code==='ESRCH') return null; throw e; }
  const {stdout}=await ps('/bin/ps',['-p',String(pid),'-o','lstart=','-o','comm='],
    {env:{...process.env, LC_ALL:'C', LANG:'C'},timeout:3000});
  const m=stdout.trim().match(/^(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+([^\r\n]+)$/);
  const start=m?.[1].replace(/\s+/g,' ');
  need(m && start && stamp.test(start) && Number.isFinite(Date.parse(start)),'UNVERIFIED_PROCESS');
  return {start,executable:m[2]};
}
async function stopped(i:Identity) {
  const live=await inspectIllustrator(i.pid);
  // A changed executable with the same start is not proof of process exit.
  need(!live || Date.parse(live.start)>Date.parse(i.start),'OLD_INSTANCE_NOT_PROVEN_STOPPED');
}
async function bound(i:Identity) {
  // Reuse the v1 recorder's single-Illustrator check. The unchanged native
  // transport addresses an application, so an ambiguous second instance is unsafe.
  const {stdout}=await ps('/bin/ps',['-axo','pid=,comm='],
    {env:{...process.env,LC_ALL:'C',LANG:'C'},timeout:3000,maxBuffer:4*1024*1024});
  const targets=stdout.trim().split('\n').map(line=>{
    const row=line.trim().match(/^(\d+)\s+(.+)$/);
    need(row,'UNVERIFIED_PROCESS_LIST'); return {pid:Number(row[1]),executable:row[2]};
  }).filter(r=>/(?:^|\/)Adobe Illustrator$/.test(r.executable));
  need(targets.length===1 && targets[0].pid===i.pid && targets[0].executable===AI,'AMBIGUOUS_TARGET');
  const live=await inspectIllustrator(i.pid);
  need(live && same(i,{pid:i.pid,...live}),'TARGET_IDENTITY_MISMATCH');
}
async function privateDir(path:string) {
  const s=await lstat(path);
  need(s.isDirectory() && s.uid===process.getuid?.() && (s.mode&0o077)===0,'UNTRUSTED_DIRECTORY');
}
async function privateText(path:string) {
  const f=await open(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  try {
    const s=await f.stat();
    need(s.isFile() && s.uid===process.getuid?.() && (s.mode&0o077)===0 && s.size<=65536,'UNTRUSTED_RECORD');
    return await f.readFile('utf8');
  } finally { await f.close(); }
}
type Approval = { approvalId:string; scope:string; expectedHead:string; from:Identity; to:Identity };
type Entry = Approval & {version:2; historicalResult:'UNKNOWN'; domain:string; terminal:Terminal; recordedAt:string};
type Terminal = { executionId:string; toolName:string; state:string; nativeReceipts?:readonly NativeReceipt[] };
export function trustedQaReadTerminal(t:Terminal) {
  // The sole v1 no-dispatch seed. An arbitrary "confirmed_not_written" is not evidence.
  if(t.state==='confirmed_not_written') return t.executionId==='qa-recovery-initial' &&
    t.toolName==='qa-new-environment-initial-state' && t.nativeReceipts===undefined;
  const r=t.nativeReceipts;
  return t.toolName==='get_document_info' && t.state==='confirmed_success' && typeof t.executionId==='string' && uuid.test(t.executionId)
    && Array.isArray(r) && r.every(x=>x && typeof x.dispatchId==='string' && uuid.test(x.dispatchId))
    && receiptsProveSynchronousReturn(t.executionId,r,r.length);
}
function context(marker:string,audit:string) {
  const dir=dirname(audit);
  need(marker===join(dir,'qa-read-unknown') && basename(audit)==='qa-operator-recovery.json','WRONG_QA_DOMAIN');
  const journal=new CoreWriteJournal(join(dir,'global-admission'));
  return {dir,journal,domain:journal.tokenFor(QA_DOMAIN)};
}
async function currentTerminal(j:CoreWriteJournal,domain:string,heldId?:string):Promise<Terminal> {
  await privateDir(j.directory);
  for(const name of await readdir(j.directory)) {
    if(!name.includes(domain)) continue;
    if(name==='record-'+domain+'.json') continue;
    if(heldId && name==='lock-'+domain+'.json') {
      const lock=JSON.parse(await privateText(join(j.directory,name)));
      need(lock.version===1 && lock.documentToken===domain && lock.pid===process.pid && lock.executionId===heldId,'FOREIGN_LOCK');
      continue;
    }
    throw Error('UNRESOLVED_DOMAIN_ARTIFACT');
  }
  if(heldId) need(await j.lockStatus(domain)==='held','LOCK_REQUIRED');
  // Journal.read validates its format and domain. Check the on-disk owner/mode too.
  await privateText(join(j.directory,'record-'+domain+'.json'));
  const r=await j.read(domain) as (Terminal|null);
  need(r && trustedQaReadTerminal(r),'UNCONFIRMED_JOURNAL');
  return {executionId:r.executionId,toolName:r.toolName,state:r.state,...(r.nativeReceipts?{nativeReceipts:r.nativeReceipts}:{})};
}
function checkApproval(a:Approval,head:string,from:Identity,used:Set<string>) {
  need(a.scope===QA_SCOPE && a.expectedHead===head && typeof a.approvalId==='string' && uuid.test(a.approvalId) && !used.has(a.approvalId)
    && valid(a.from) && same(a.from,from) && valid(a.to) && Date.parse(a.to.start)>Date.parse(from.start),'STALE_OR_INVALID_APPROVAL');
}
async function history(marker:string,audit:string) {
  const {dir,domain}=context(marker,audit);
  await privateDir(dir);
  const v1=await privateText(audit);
  need(digest(v1)===GENESIS && digest(await privateText(marker))===QA_MARKER_SHA256,'GENESIS_OR_MARKER_CHANGED');
  const g=JSON.parse(v1);
  await stopped({pid:g.oldIllustratorPid,start:g.oldIllustratorStart,executable:AI});
  need(await inspectIllustrator(g.oldRuntimePid)===null,'HISTORICAL_RUNTIME_NOT_ABSENT');
  let head=GENESIS, tip:Identity={pid:g.newIllustratorPid,start:g.newIllustratorStart,executable:g.newIllustratorExecutable};
  const used=new Set<string>();
  const names=new Set((await readdir(dir)).filter(n=>n.startsWith(basename(audit)+'.')));
  while(names.size) {
    const name=basename(audit)+'.next.'+head;
    need(names.delete(name),'BROKEN_CHAIN_OR_INCOMPLETE_APPEND');
    const bytes=await privateText(join(dir,name));
    const envelope=JSON.parse(bytes), e:Entry=envelope.entry;
    need(envelope.sha256===digest(JSON.stringify(e)) && e.version===2 && e.domain===domain &&
      e.historicalResult==='UNKNOWN' && Number.isFinite(Date.parse(e.recordedAt)) && trustedQaReadTerminal(e.terminal),'INVALID_AUDIT_ENTRY');
    checkApproval(e,head,tip,used);
    used.add(e.approvalId); tip=e.to; head=digest(bytes);
  }
  return {head,tip,used};
}
/** Preflight is advisory. Admission repeats this under the same lock used by append. */
export async function qaRecoveryValid(marker:string,audit:string,heldId?:string):Promise<boolean>{
  try {
    const {journal,domain}=context(marker,audit);
    const {tip}=await history(marker,audit);
    await currentTerminal(journal,domain,heldId);
    await bound(tip);
    return true;
  } catch { return false; }
}

/** Local operator only; never registered as an MCP tool, never called by admission.
 * Caller supplies approval for this exact head AND both full identities. */
export async function appendQaRecovery(marker:string,audit:string,input:Approval):Promise<string> {
  const a:Approval=structuredClone(input);
  const {dir,journal,domain}=context(marker,audit);
  await privateDir(dir); await privateDir(journal.directory);
  const id=randomUUID(), lock=await journal.acquire(domain,id);
  let publishing=false;
  try {
    const {head,tip,used}=await history(marker,audit);
    checkApproval(a,head,tip,used);
    const terminal=await currentTerminal(journal,domain,id);
    await stopped(tip); await bound(a.to);
    const entry:Entry={...a,version:2,domain,historicalResult:'UNKNOWN',terminal,recordedAt:new Date().toISOString()};
    const bytes=JSON.stringify({entry,sha256:digest(JSON.stringify(entry))})+'\n';
    need(Buffer.byteLength(bytes)<=65536,'ENTRY_TOO_LARGE');
    const pending=audit+'.pending';
    const f=await open(pending,'wx',0o600);
    publishing=true;
    try { await f.writeFile(bytes); await f.sync(); } finally { await f.close(); }
    await stopped(tip); await bound(a.to);
    await link(pending,audit+'.next.'+head); // publish once, never replace a predecessor or successor
    await unlink(pending);
    const d=await open(dir,'r'); try { await d.sync(); } finally { await d.close(); }
    publishing=false;
    return digest(bytes);
  } finally {
    // After a crash/ambiguous publish, leave the existing domain lock in place.
    if(!publishing) await lock.release();
  }
}
