import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,symlink,writeFile,readFile} from 'node:fs/promises';import {randomUUID} from 'node:crypto';
import {RuntimeStateAccessAudit} from './runtime-state-audit.mjs';
test('audit logs real scoped operations and rejects outside paths and symlinks before action',async()=>{
 const parent=await mkdtemp('/private/tmp/r6b-audit-');const root=parent+'/state';await mkdir(root);const runID=randomUUID();const a=await RuntimeStateAccessAudit.create({domain:'qa',runID,stateRoot:root,auditDirectory:parent+'/audit'});
 let calls=0;await a.access('Fixture',root+'/file','create',async()=>{calls++;await writeFile(root+'/file','value')});
 await assert.rejects(a.access('Fixture',parent+'/outside','create',async()=>{calls++}));
 await symlink(parent,root+'/alias');await assert.rejects(a.access('Fixture',root+'/alias/file','create',async()=>{calls++}));
 await assert.rejects(a.access('Fixture',root+'/error','write',async()=>{throw new Error('EXPECTED')}));
 await a.close();assert.equal(calls,1);const lines=(await readFile(parent+'/audit/'+runID+'.jsonl','utf8')).trim().split('\n').map(JSON.parse);assert.deepEqual(lines.map(x=>x.event),['begin','complete','begin','failed']);assert.equal(lines[0].target.relativePath,'file');
});
test('r7 candidate state domain is accepted without sharing the older QA namespace',async()=>{
 const parent=await mkdtemp('/private/tmp/r7a-state-audit-');const root=parent+'/state';await mkdir(root);const runID=randomUUID();
 const audit=await RuntimeStateAccessAudit.create({domain:'r7a-p0-01-candidate',runID,stateRoot:root,auditDirectory:parent+'/audit'});
 await audit.close();
});
