// Run outside the distribution. Each case gets a new synthetic account and directory.
// Test fixtures below never read the system account's DPM state.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const base=process.env.DPM_PRODUCT_OFFLINE_BASE??'/private/tmp/dpm-product-execution';
const resources=path.join(base,'DPM Desktop.app/Contents/Resources');
const node=path.join(resources,'DPMRuntime/node/bin/node');
const adapter=path.join(resources,'DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs');
const entrypoint=path.join(resources,'DPMRuntime/app/dist/src/mcp/http.js');
const preload=fileURLToPath(new URL('./product-offline-native.mjs',import.meta.url));
const hash=(data)=>createHash('sha256').update(data).digest('hex');
const ledgerGenesis=hash('DPM_PRODUCT_EXECUTIONS_GENESIS_V1');
for(const p of [node,adapter,entrypoint,preload]) assert.ok(fs.statSync(p).isFile(),p);
const uuid='01234567-0000-4000-9000-0123456789ab';
const selected=process.argv.slice(2);
const allCases=['cold','no-scope','historical','pending','ledger-truncated','chain','master-switch','invalid-target','unknown'];
assert.ok(selected.every(s=>allCases.includes(s)));
const report={test:'External SDK against packaged product launcher and HTTP runtime', packageRoot:resources,
  hashes:Object.fromEntries([node,adapter,entrypoint,preload].map(p=>[p,hash(fs.readFileSync(p))])),started:new Date().toISOString(),cases:[]};
const reportPath=path.join(base,'offline-report-'+randomUUID()+'.json');
function save(){fs.writeFileSync(reportPath,JSON.stringify(report,null,2));}
console.log('report',reportPath);
const dir=(p)=>fs.mkdirSync(p,{recursive:true,mode:0o700});
async function allocatePort(){
  const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');const {port}=listener.address();await new Promise(r=>listener.close(r));return port;
}
function dataFrom(result){
  if(result.structuredContent) return result.structuredContent;
  const s=result.content?.find(c=>c.type==='text')?.text;
  try{return JSON.parse(s);}catch{return {message:s};}
}
async function run(caseName){
  const root=fs.mkdtempSync(base+'/offline-');
  const materials=path.join(root,'materials');dir(materials);dir(path.join(root,'home'));dir(path.join(root,'tmp'));
  const support=path.join(root,'home','Library','Application Support','com.dpm.desktop.delivery02');
  const journal=path.join(support,'global-admission');
  const domain=hash('illustrator-global-execution-domain-v1');
  const prior=path.join(journal,'record-'+domain+'.json');
  const executionDir=path.join(journal,'product-executions');
  let baselineHead=ledgerGenesis;
  dir(journal);
  function appendSyntheticLedger(id,sequence,state,previousHash){
    const event={version:1,kind:'PRODUCT_EXECUTION',sequence,previousHash,executionId:id,toolName:'get_document_info',state,recordedAt:new Date().toISOString()};
    const sha256=hash(JSON.stringify(event));fs.writeFileSync(path.join(executionDir,String(sequence).padStart(12,'0')+'.'+id+'.'+state+'.json'),JSON.stringify({event,sha256})+'\n',{mode:0o600});return sha256;
  }
  if(caseName!=='cold'&&caseName!=='ledger-truncated'){
    const executionId=randomUUID();
    dir(executionDir);baselineHead=appendSyntheticLedger(executionId,1,'dispatch_pending',ledgerGenesis);baselineHead=appendSyntheticLedger(executionId,2,'confirmed_success',baselineHead);
    fs.writeFileSync(prior,JSON.stringify({version:1,documentToken:domain,executionId,toolName:'get_document_info',state:'confirmed_success',productContractVersion:1,productHistoryHead:baselineHead,updatedAt:new Date().toISOString(),
      nativeReceipts:[{requestId:executionId,dispatchId:randomUUID(),outcome:'native_returned',exitCode:0,signal:null}]}),{mode:0o600});
  }
  if(caseName==='historical')fs.writeFileSync(path.join(support,'qa-read-unknown'),'offline synthetic historical UNKNOWN',{mode:0o600});
  if(caseName==='pending'){
    appendSyntheticLedger(randomUUID(),3,'dispatch_pending',baselineHead);
  }
  if(caseName==='ledger-truncated'){
    const id=randomUUID();dir(executionDir);let previousHash=ledgerGenesis;
    for(const [sequence,state] of [[1,'dispatch_pending'],[2,'confirmed_success']]){
      const event={version:1,kind:'PRODUCT_EXECUTION',sequence,previousHash,executionId:id,toolName:'get_document_info',state,recordedAt:new Date().toISOString()};
      const digest=hash(JSON.stringify(event));fs.writeFileSync(path.join(executionDir,String(sequence).padStart(12,'0')+'.'+id+'.'+state+'.json'),JSON.stringify({event,sha256:digest})+'\n',{mode:0o600});previousHash=digest;
    }
    fs.writeFileSync(prior,JSON.stringify({version:1,documentToken:domain,executionId:id,toolName:'get_document_info',state:'confirmed_success',productContractVersion:1,productHistoryHead:previousHash,updatedAt:new Date().toISOString(),
      nativeReceipts:[{requestId:id,dispatchId:randomUUID(),outcome:'native_returned',exitCode:0,signal:null}]}),{mode:0o600});
    fs.rmSync(path.join(executionDir,fs.readdirSync(executionDir)[0]));fs.rmSync(path.join(executionDir,fs.readdirSync(executionDir)[0]));
  }
  const scope={masterPath:path.join(materials,'MASTER.ai'),workPath:path.join(materials,'WORK.ai'),edit:{uuid,opacity:65},pngPath:path.join(materials,'preview.png'),pdfPath:path.join(materials,'proof.pdf')};
  const masterBytes=Buffer.from('Synthetic document bytes, no Illustrator data.\n');fs.writeFileSync(scope.masterPath,masterBytes,{mode:0o600});
  const result={name:caseName,root,initialState:caseName==='cold'?'absent terminal':'fabricated prior terminal in fresh synthetic home',steps:[]};report.cases.push(result);
  const childArgs=['--permission','--allow-fs-read='+resources,'--allow-fs-read='+preload,'--allow-fs-read='+root,'--allow-fs-write='+root,'--import',preload,adapter];
  const port=await allocatePort(), token=randomBytes(32).toString('hex'), url=new URL('http://127.0.0.1:'+port+'/mcp');
  const env={HOME:path.join(root,'home'),TMPDIR:path.join(root,'tmp'),PATH:'/no-executables',LANG:'en_US.UTF-8',DPM_OFFLINE_ROOT:root,DPM_PRODUCT_OFFLINE_BASE:base,DPM_MCP_HTTP_PORT:String(port),DPM_MCP_ACCESS_TOKEN:token};
  if(caseName!=='no-scope')env.DPM_PRODUCT_SCOPE=JSON.stringify(scope);
  const child=spawn(node,childArgs,{cwd:root,env,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  let stderr='',stdout='';child.stderr.setEncoding('utf8');child.stdout.setEncoding('utf8');
  const ready=new Promise((resolve,reject)=>{
    child.stderr.on('data',s=>{stderr+=s;});
    child.stdout.on('data',s=>{stdout+=s;if(stdout.split('\n').includes('DPM_PRODUCT_READY pid='+child.pid+' port='+port))resolve();});
    child.once('error',reject);child.once('exit',code=>reject(new Error('adapter exited '+code+' '+stderr.slice(-1000))));
  });
  let client,transport;
  const events=()=>fs.existsSync(path.join(root,'events.ndjson'))?fs.readFileSync(path.join(root,'events.ndjson'),'utf8').trim().split('\n').map(JSON.parse):[];
  function currentTerminal(){return fs.existsSync(prior)?JSON.parse(fs.readFileSync(prior,'utf8')):null;}
  async function call(label,name,args,expectation,checks){
    const start=events().length; const prev=fs.existsSync(prior)?hash(fs.readFileSync(prior)):null;
    const wire=await client.callTool({name,arguments:args},undefined,{timeout:8000});
    const value=dataFrom(wire), delta=events().slice(start); const record=currentTerminal();
    const after=fs.existsSync(prior)?hash(fs.readFileSync(prior)):null;
    const row={label,name,error:wire.isError===true,result:value,native:delta.filter(e=>e.type==='simulated-native'),effects:delta.filter(e=>e.type==='effect'),guardRejections:delta.filter(e=>e.type==='script-guard-rejection'),simulationErrors:delta.filter(e=>e.type==='simulator-failure'),
      journal:{state:record?.state??null,tool:record?.toolName??null,receipts:record?.nativeReceipts?.length??0,changed:prev!==after},expectation};
    result.steps.push(row);save();
    if(expectation==='admitted'){assert.ok(!row.error,label+': '+JSON.stringify(value));assert.ok(row.native.length>0,label);assert.equal(row.journal.state,'confirmed_success');assert.equal(row.journal.tool,name);assert.equal(row.native.length,row.journal.receipts);}
    else{assert.ok(row.error,label+': '+JSON.stringify(value));if(expectation!=='unknown-after-effect')assert.equal(row.effects.length,0,label);if(expectation==='zero-dispatch')assert.equal(row.native.length,0,label);}
    assert.deepEqual(row.simulationErrors,[]);checks?.(row);
  }
  const read={coordinate_system:'document'}, copy={masterPath:scope.masterPath,workPath:scope.workPath}, edit={uuid,properties:{opacity:65},coordinate_system:'document'};
  try{
    await Promise.race([ready,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('adapter readiness timeout')),8000);timer.unref();})]);
    transport=new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer '+token}}});
    client=new Client({name:'offline-product-acceptance',version:'1'});await client.connect(transport);
    if(caseName==='cold'||caseName==='historical'||caseName==='pending'||caseName==='ledger-truncated'){const unknown=path.join(support,'qa-read-unknown');const before=fs.existsSync(unknown)?hash(fs.readFileSync(unknown)):null;await call(caseName,'get_document_info',read,'zero-dispatch',r=>assert.equal(r.result.code,caseName==='cold'?'PRODUCT_HISTORY_UNVERIFIED':caseName==='ledger-truncated'?'UNKNOWN_EXECUTION_BLOCKED':caseName==='pending'?'UNKNOWN_EXECUTION_BLOCKED':'HISTORICAL_UNKNOWN_BLOCKED'));assert.equal(fs.existsSync(unknown)?hash(fs.readFileSync(unknown)):null,before,'historical UNKNOWN bytes changed');}
    else if(caseName==='no-scope'){await call('no operator write scope','create_work_copy',copy,'zero-dispatch',r=>assert.equal(r.result.code,'PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED'));}
    else{
      if(caseName==='chain'){
        const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'create_work_copy',arguments:copy}})});
        assert.equal(response.status,401);assert.equal(events().filter(e=>e.type==='simulated-native').length,0);result.steps.push({label:'missing bearer',httpStatus:401,native:[],effects:[]});
        await call('MASTER as copy destination','create_work_copy',{...copy,workPath:scope.masterPath},'zero-dispatch');
        await call('write before work copy','modify_object',edit,'zero-dispatch');
        await call('scoped source metadata','get_document_info',read,'admitted',r=>{assert.equal(r.result.filePath,scope.masterPath);assert.ok(r.native.some(e=>e.codePath==='get_document_info'));});
      }
      let returnedSession;
      await call('make verified copy','create_work_copy',copy,'admitted',r=>{assert.equal(r.result.ok,true);returnedSession=r.result.value.sessionId;assert.equal(r.result.value.verification.workCopySha256,hash(masterBytes));assert.ok(r.native.some(e=>e.codePath==='open_document'));assert.deepEqual(fs.readFileSync(scope.workPath),masterBytes);});
      if(caseName==='chain')await call('repeat work-copy request','create_work_copy',copy,'zero-dispatch',r=>assert.equal(r.result.code,'PRODUCT_SCOPE_DENIED'));
      if(caseName==='invalid-target'){
        fs.writeFileSync(path.join(root,'hide-target'),'simulate approved object becoming hidden');
        await call('object changed before native write','modify_object',edit,'zero-effect',r=>{assert.ok(r.native.some(e=>e.codePath==='modify_object'));assert.ok(r.guardRejections.some(e=>e.message.includes('PRODUCT_OBJECT_IDENTITY_CHANGED')));});
      }else if(caseName==='unknown'){
        fs.writeFileSync(path.join(root,'lose-result'),'simulate result loss after an edit');
        await call('result lost after simulated write','modify_object',edit,'unknown-after-effect',r=>{
          assert.equal(r.journal.state,'unknown_execution_result');assert.ok(r.effects.some(e=>e.operation==='opacity'));
        });
        await call('save after UNKNOWN','dpm_save_work_copy',{sessionId:returnedSession},'zero-dispatch');
        await call('read after UNKNOWN','get_document_info',read,'zero-dispatch',r=>assert.equal(r.result.code,'UNKNOWN_EXECUTION_BLOCKED'));
      }else if(caseName==='master-switch'){
        fs.writeFileSync(path.join(root,'switch-to-master'),'simulate operator switching active document');
        await call('switch to MASTER before edit','modify_object',edit,'zero-effect',r=>{assert.ok(r.native.some(e=>e.codePath==='modify_object'&&e.document===scope.masterPath));assert.ok(r.guardRejections.some(e=>e.message.includes('PRODUCT_ACTIVE_DOCUMENT_CHANGED')));});
      }else{
        await call('wrong object UUID','modify_object',{...edit,uuid:randomUUID()},'zero-dispatch');
        await call('wrong PNG destination','export',{target:'artboard:0',format:'png',output_path:scope.masterPath},'zero-dispatch');
        await call('unsupported tool','save_document',{},'zero-dispatch');
        await call('change object opacity','modify_object',edit,'admitted',r=>{assert.equal(r.result.success,true);assert.ok(r.effects.some(e=>e.operation==='opacity'&&e.doc===scope.workPath&&e.uuid===uuid&&e.value===65));});
        await call('export before saving edit','export',{target:'artboard:0',format:'png',output_path:scope.pngPath},'zero-dispatch',r=>assert.equal(r.result.code,'PRODUCT_WORK_COPY_SAVE_REQUIRED'));
        await call('save with foreign session','dpm_save_work_copy',{sessionId:randomUUID()},'zero-dispatch',r=>assert.equal(r.result.code,'PRODUCT_WORK_COPY_BINDING_REQUIRED'));
        await call('save exact managed copy','dpm_save_work_copy',{sessionId:returnedSession},'admitted',r=>{
          assert.equal(r.result.value.saved,true);assert.equal(r.result.value.path,scope.workPath);
          assert.deepEqual(JSON.parse(fs.readFileSync(scope.workPath,'utf8')),{synthetic:true,uuid,opacity:65});assert.ok(r.effects.some(e=>e.operation==='save'&&e.doc===scope.workPath));
        });
        await call('export PNG','export',{target:'artboard:0',format:'png',output_path:scope.pngPath},'admitted',r=>{assert.ok(r.effects.some(e=>e.operation==='PNG'&&e.doc===scope.workPath));assert.ok(fs.statSync(scope.pngPath).size>0);});
        await call('export PDF','export_pdf',{output_path:scope.pdfPath},'admitted',r=>{assert.ok(r.effects.some(e=>e.operation==='PDF'&&e.doc===scope.workPath));assert.ok(fs.statSync(scope.pdfPath).size>0);});
        await call('reuse copy after PDF saveAs','get_document_info',read,'zero-dispatch',r=>assert.equal(r.result.code,'PRODUCT_WORK_COPY_BINDING_EXPIRED'));
        const pngInfo=execFileSync('/usr/bin/sips',['-g','pixelWidth','-g','pixelHeight',scope.pngPath],{encoding:'utf8'});
        const pdfInfo=execFileSync('pdfinfo',[scope.pdfPath],{encoding:'utf8'});
        assert.match(pngInfo,/pixelWidth: 1/);assert.match(pngInfo,/pixelHeight: 1/);
        assert.match(pdfInfo,/Pages:\s+1/);assert.match(pdfInfo,/Page size:\s+100 x 100 pts/);
        result.decoded={png:{reader:'sips',width:1,height:1,sha256:hash(fs.readFileSync(scope.pngPath))},
          pdf:{reader:'Poppler pdfinfo',pages:1,pageSizePt:[100,100],sha256:hash(fs.readFileSync(scope.pdfPath))}};

      }
    }
    assert.deepEqual(fs.readFileSync(scope.masterPath),masterBytes);
    result.masterSha256=hash(masterBytes);result.status='passed';
  }finally{
    if(client){await transport.terminateSession().catch(()=>{});await client.close().catch(()=>{});}
    if(child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');
    const deadline=setTimeout(()=>child.kill('SIGKILL'),3000);deadline.unref();
    const [exitCode,signal]=await closed;clearTimeout(deadline);
    result.childExit={exitCode,signal};result.isolation=events().find(e=>e.type==='isolation');
    if(!result.isolation||exitCode!==0){result.status='failed';result.adapterError=stderr.slice(-1800).replaceAll(token,'[redacted]');}
    save();
  }
}
for(const name of selected.length?selected:allCases){
  try{await run(name);}catch(e){const row=report.cases.at(-1);row.status='failed';row.failure=String(e);save();}
  const current=report.cases.at(-1);console.log(name,current.status,current.failure??'');
}
report.finished=new Date().toISOString();report.passed=report.cases.every(c=>c.status==='passed');save();
process.exitCode=report.passed?0:1;
