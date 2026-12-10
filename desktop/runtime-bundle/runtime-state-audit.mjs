import { lstat, realpath, mkdir, open } from 'node:fs/promises';
import { resolve, relative, dirname, join, isAbsolute, sep } from 'node:path';
const runPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
async function canonicalTarget(path) {
  let current=resolve(path);const missing=[];
  for (;;) {
    try { const st=await lstat(current); if(st.isSymbolicLink()) throw new Error('AUDIT_SYMLINK');
      const actual=await realpath(current); if(actual!==current) throw new Error('AUDIT_ALIAS');
      return join(actual,...missing.reverse());
    } catch(error) {if(error.code!=='ENOENT')throw error;const parent=dirname(current);if(parent===current)throw error;missing.push(current.slice(parent.length+1));current=parent;}
  }
}
export class RuntimeStateAccessAudit {
  static async create({domain,runID,stateRoot,auditDirectory}) {
    if(!['qa','production','qa-candidate','plan-b-qa','r7a-p0-01-candidate'].includes(domain)||!runPattern.test(runID)||!isAbsolute(stateRoot)||!isAbsolute(auditDirectory))throw new Error('AUDIT_CONFIG');
    const root=await canonicalTarget(stateRoot);if(!(await lstat(root)).isDirectory())throw new Error('AUDIT_ROOT');
    await mkdir(auditDirectory,{recursive:true,mode:0o700});const dir=await canonicalTarget(auditDirectory);
    const file=await open(join(dir,runID+'.jsonl'),'wx',0o600);
    return new RuntimeStateAccessAudit(root,domain,runID,file);
  }
  constructor(root,domain,runID,file){this.root=root;this.domain=domain;this.runID=runID;this.file=file;this.tail=Promise.resolve();this.closed=false;}
  access(component,target,operation,action){
    if(this.closed)return Promise.reject(new Error('AUDIT_CLOSED'));
    if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(component)||!['read','create','write','delete','rename'].includes(operation)||typeof action!=='function')return Promise.reject(new Error('AUDIT_OPERATION'));
    const task=this.tail.then(async()=>{
      const normalized=await canonicalTarget(target);const rel=relative(this.root,normalized);
      if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw new Error('AUDIT_OUTSIDE_ROOT');
      const row={domain:this.domain,runID:this.runID,component,operation,target:{relativePath:rel}};
      const append=async(event)=>{await this.file.write(JSON.stringify({...row,event})+'\n');await this.file.sync();};
      await append('begin');
      try{const value=await action();await canonicalTarget(target);await append('complete');return value;}
      catch(error){await append('failed');throw error;}
    });this.tail=task.catch(()=>{});return task;
  }
  async close(){if(this.closed)return;this.closed=true;await this.tail;await this.file.close();}
}
