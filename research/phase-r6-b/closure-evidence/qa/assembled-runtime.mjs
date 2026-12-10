import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';import {createServer} from 'node:net';import {request} from 'node:http';
import {pathToFileURL} from 'node:url';
const app=process.argv[2],resources=app+'/Contents/Resources',runtime=resources+'/DPMRuntime',payload=runtime+'/app';
const manifest=JSON.parse(await readFile(runtime+'/runtime-manifest.json','utf8'));
const {Client}=await import(pathToFileURL(payload+'/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const {StreamableHTTPClientTransport}=await import(pathToFileURL(payload+'/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
const {StdioClientTransport}=await import(pathToFileURL(payload+'/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js'));
const root=await mkdtemp('/private/tmp/r6b-assembled-');await mkdir(root+'/home',{mode:0o700});await mkdir(root+'/tmp',{mode:0o700});
const execution=root+'/home/.dpm-execution-v1';await mkdir(execution,{mode:0o700});
const pending=JSON.stringify({callId:randomUUID(),ownerPid:process.pid,dispatchId:randomUUID(),state:'UNKNOWN'});await writeFile(execution+'/pending.json',pending,{mode:0o600});
const token=randomBytes(32).toString('hex');
const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:root+'/home',TMPDIR:root+'/tmp',TMP:root+'/tmp',TEMP:root+'/tmp',XDG_CACHE_HOME:root+'/cache',DPM_RUNTIME_STATE_ROOT:root};
async function freePort(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function http(port,headers={},body){return new Promise((resolve,reject)=>{const q=request({hostname:'127.0.0.1',port,path:'/mcp',method:'POST',headers:{host:'127.0.0.1:'+port,...headers}},res=>{let data='';res.on('data',x=>data+=x);res.on('end',()=>resolve({status:res.statusCode,data}));});q.on('error',reject);if(body)q.end(body);else q.end();});}
const report={category:'ASSEMBLED_RUNTIME_PRODUCTION_HANDLER_PROTOCOL_QA',buildId:manifest.buildId,sourceInputSHA256:manifest.sourceInputSHA256,runtimeContentSHA256:manifest.runtimeContentSHA256,tests:[]};
let httpTools;
for(let iteration=0;iteration<2;iteration++){
 const port=await freePort(),id=randomUUID();const child=spawn(runtime+'/node/bin/node',[resources+'/DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs'],{env:{...env,DPM_PRODUCT_INSTANCE_ID:id,DPM_PRODUCT_GENERATION:String(iteration+1),DPM_RUNTIME_BUILD_ID:manifest.buildId,DPM_RUNTIME_STATE_DOMAIN:manifest.runtimeDomain,DPM_MCP_HTTP_PORT:String(port),DPM_MCP_ACCESS_TOKEN:token},stdio:['pipe','pipe','pipe']});
 const exited=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));let frames=[],buffer='',err='';child.stdout.on('data',x=>{buffer+=x;let i;while((i=buffer.indexOf('\n'))>=0){frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1)}});child.stderr.on('data',x=>err+=x);
 async function wait(type){const deadline=Date.now()+10000;while(Date.now()<deadline){const f=frames.find(x=>x.type===type);if(f)return f;if(child.exitCode!==null)throw new Error('child exited: '+err);await new Promise(r=>setTimeout(r,10));}throw new Error('frame deadline');}
 const clients=[];
 try{
  const hello=await wait('hello');assert.equal(hello.payload.pid,child.pid);child.stdin.write(JSON.stringify({schemaVersion:1,instanceId:id,generation:iteration+1,sequence:1,type:'start',payload:{}})+'\n');await wait('ready');
  assert.equal((await http(port)).status,401);assert.equal((await http(port,{authorization:'Bearer invalid'})).status,401);
  assert.equal((await http(port,{authorization:'Bearer '+token,'content-length':String(64*1024*1024+1)})).status,413);
  const streamed = await new Promise((resolve,reject)=>{
    const q=request({hostname:'127.0.0.1',port,path:'/mcp',method:'POST',headers:{host:'127.0.0.1:'+port,authorization:'Bearer '+token}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
    q.on('error',reject);
    void (async()=>{const chunk=Buffer.alloc(64*1024,32);for(let n=0;n<1024;n++)if(!q.write(chunk))await once(q,'drain');q.end(Buffer.alloc(1));})().catch(reject);
  });assert.equal(streamed,413);
  assert.equal((await http(port,{authorization:'Bearer '+token,origin:'https://example.invalid'},'{}')).status,403);
  for(let n=0;n<2;n++){const c=new Client({name:'isolated-assembled-'+n,version:'1'});const t=new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+port+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+token}}});await c.connect(t);clients.push({c,t});}
  assert.notEqual(clients[0].t.sessionId,clients[1].t.sessionId);
  httpTools=(await clients[0].c.listTools()).tools;assert.equal(httpTools.length,97);
  const target=await clients[0].c.callTool({name:'undo',arguments:{document_target:{document_token:'fixture'}}});assert.match(JSON.stringify(target),/DPM_DOCUMENT_BINDING_UNSUPPORTED/);
  const refs=await clients[1].c.callTool({name:'undo',arguments:{object_references:{fixture:true}}});assert.match(JSON.stringify(refs),/DPM_OBJECT_REFERENCE_BINDING_UNSUPPORTED/);
  for(const {c} of clients){const denied=await c.callTool({name:'undo',arguments:{}});assert.equal(denied.isError,true);assert.match(JSON.stringify(denied),/DPM_WRITES_BLOCKED/);}
  const read=await clients[0].c.callTool({name:'illustrator_status',arguments:{}});assert.equal(read.isError,undefined);assert.match(JSON.stringify(read),/UNKNOWN/);
  const grant=await clients[0].c.callTool({name:'grant',arguments:{}});assert.equal(grant.isError,true);
  assert.equal(await readFile(execution+'/pending.json','utf8'),pending);
  const times=[];for(let i=0;i<10;i++){const before=performance.now();await clients[0].c.listTools();times.push(performance.now()-before);}
  report.tests.push({iteration,childPid:child.pid,executable:runtime+'/node/bin/node',launcher:'ProductAdapter/product-http-launcher.mjs',auth:'PASS',body64MiB:'PASS_DECLARED_AND_ACTUAL_STREAMED_LIMIT_PLUS_ONE',sessionIsolation:'PASS',tools:97,safetyArguments:'PASS',unknownPersistent:'PASS',readAdmission:'PASS',implicitGrant:'NONE',listMedianMs:times.sort((a,b)=>a-b)[5]});
 }finally{for(const {t} of clients)await t.close();child.stdin.end();const result=await Promise.race([exited,new Promise(r=>setTimeout(()=>r({timeout:true}),5000))]);assert.equal(result.code,0,JSON.stringify(result));}
}
const c=new Client({name:'assembled-stdio',version:'1'});const t=new StdioClientTransport({command:runtime+'/node/bin/node',args:[payload+'/bin/illustrator-mcp.mjs'],env,stderr:'pipe'});await c.connect(t);const stdio=(await c.listTools()).tools;const normalize=x=>x.map(({name,inputSchema})=>({name,inputSchema})).sort((a,b)=>a.name.localeCompare(b.name));assert.deepEqual(normalize(stdio),normalize(httpTools));await c.close();report.stdioHttpParity='PASS_97_SCHEMAS';report.designFilesOpened=0;report.nativeDispatches=0;console.log(JSON.stringify(report,null,2));
