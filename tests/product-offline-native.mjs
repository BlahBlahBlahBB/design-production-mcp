// External acceptance fixture. Executed only via --import in the restricted package child.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import net from 'node:net';
import vm from 'node:vm';
import {crc32,deflateSync} from 'node:zlib';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const root = process.env.DPM_OFFLINE_ROOT;
const offlineBase=process.env.DPM_PRODUCT_OFFLINE_BASE??'/private/tmp/dpm-product-execution';
assert.ok(root.startsWith(path.join(offlineBase,'offline-')) && /^offline-[a-zA-Z0-9]+$/.test(path.basename(root)));
assert.equal(process.permission.has('child'), false);
assert.equal(process.permission.has('addons'), false);
assert.equal(process.permission.has('worker'), false);
assert.equal(process.permission.has('fs.read', '/Users'), false);
assert.equal(process.permission.has('fs.write', '/Applications'), false);
const record = (event) => fs.appendFileSync(path.join(root, 'events.ndjson'), JSON.stringify(event) + '\n');
record({ type:'isolation', childProcesses:false, nativeAddons:false, workers:false, accessToUsers:false });
// The test child only accepts the harness's loopback SDK connection.
net.Socket.prototype.connect = function(){throw new Error('OFFLINE_OUTBOUND_SOCKET_DENIED');};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function(port,host,...args){
  assert.equal(port,Number(process.env.DPM_MCP_HTTP_PORT));assert.equal(host,'127.0.0.1');
  return listen.call(this,port,host,...args);
};
const originalExists = fs.existsSync.bind(fs);
fs.existsSync = p => typeof p === 'string' && p.startsWith('/Applications/') ? false : originalExists(p);
os.userInfo = () => ({ username:'offline', uid:process.getuid(), gid:process.getgid(), shell:'/bin/false', homedir:path.join(root,'home') });
os.homedir = () => path.join(root,'home');
const primary = path.join(root, 'materials','MASTER.ai');
const uuid = '01234567-0000-4000-9000-0123456789ab';
const temp = path.join(root,'tmp');
const safePath = (p) => {
  const s = path.resolve(String(p));
  assert.ok(s === path.join(root,'materials') || s.startsWith(temp + '/') || s.startsWith(path.join(root,'materials') + '/'), 'simulator file outside fixture');
  return s;
};
class Folder {
  constructor(p) { this.fsName = safePath(p); }
  get exists() { return fs.existsSync(this.fsName); }
}
Folder.fs = 'Macintosh';
class File {
  constructor(p) { this.fsName = safePath(p); this.name=path.basename(this.fsName); }
  get exists() { return fs.existsSync(this.fsName); }
  get parent() { return new Folder(path.dirname(this.fsName)); }
  open(mode) { assert.ok(this.fsName.startsWith(temp + '/')); this.mode=mode; return mode === 'r' ? this.exists : mode === 'w'; }
  read() { assert.equal(this.mode,'r'); return fs.readFileSync(this.fsName,'utf8'); }
  write(data) { assert.equal(this.mode,'w'); fs.writeFileSync(this.fsName,data); }
  close() { this.mode=undefined; }
}
// Both exported fixtures encode the edited shade and can be opened by real readers.
function syntheticPng(opacity) {
  function chunk(name,body) {
    const type=Buffer.from(name), length=Buffer.alloc(4), crc=Buffer.alloc(4);
    length.writeUInt32BE(body.length); crc.writeUInt32BE(crc32(Buffer.concat([type,body])));
    return Buffer.concat([length,type,body,crc]);
  }
  const header=Buffer.alloc(13); header.writeUInt32BE(1);header.writeUInt32BE(1,4);header[8]=8; // grayscale
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,Math.round(255*(1-opacity/100))]))),chunk('IEND',Buffer.alloc(0))]);
}
function syntheticPdf(opacity) {
  const commands=(1-opacity/100).toFixed(3)+' g 10 30 20 10 re f\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    '<< /Length '+commands.length+' >>\nstream\n'+commands+'endstream'];
  let body='%PDF-1.4\n';const positions=[];
  for(const [i,object] of objects.entries()){positions.push(body.length);body+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
  const xref=body.length;body+='xref\n0 5\n0000000000 65535 f \n';
  for(const position of positions)body+=String(position).padStart(10,'0')+' 00000 n \n';
  return Buffer.from(body+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
}
const app = {name:'Synthetic Illustrator', version:'30.8.1', documents:[]};
function openSynthetic(file) {
  assert.ok(file.exists);
  const ab = [{ name:'Synthetic board',artboardRect:[0,100,100,0] }];
  ab.getActiveArtboardIndex = () => 0;
  ab.setActiveArtboardIndex = (i) => assert.equal(i,0);
  const item = { uuid, typename:'PathItem', name:'Synthetic object', locked:false, hidden:false, stroked:false, filled:false, note:'', width:20, height:10, position:[10,40], geometricBounds:[10,40,30,30], visibleBounds:[10,40,30,30] };
  let opacity=100;
  Object.defineProperty(item,'opacity',{get:()=>opacity,set:(value)=>{opacity=value; doc.saved=false; record({type:'effect',operation:'opacity',doc:doc.fullName.fsName,uuid,value});}});
  const doc = {
    fullName:file, name:file.name, saved:true, width:100,height:100,documentColorSpace:'RGB',rulerUnits:'pt',
    colorProfileName:'sRGB',rasterEffectSettings:{resolution:72},artboards:ab,textFrames:[],pageItems:[item],layers:[],selection:[],
    getPageItemFromUuid:(key)=> key===uuid ? item : undefined,
    activate(){app.activeDocument=doc;},
    exportFile(output, fmt){ assert.equal(fmt, 'PNG24'); fs.writeFileSync(output.fsName,syntheticPng(opacity));record({type:'effect',operation:'PNG',doc:this.fullName.fsName,path:output.fsName}); },
    saveAs(output){fs.writeFileSync(output.fsName,syntheticPdf(opacity));record({type:'effect',operation:'PDF',doc:this.fullName.fsName,path:output.fsName}); this.fullName=output;this.name=output.name;},
    save(){assert.notEqual(this.fullName.fsName,primary);fs.writeFileSync(this.fullName.fsName,JSON.stringify({synthetic:true,uuid,opacity}));record({type:'effect',operation:'save',doc:this.fullName.fsName});this.saved=true;}
  };
  app.documents.push(doc);doc.activate();return doc;
}
app.open=openSynthetic;
openSynthetic(new File(primary));
const ctx=vm.createContext({app,File,Folder,$:{global:{},os:'Macintosh'},DocumentColorSpace:{RGB:'RGB',CMYK:'CMYK'},RulerUnits:{Points:'pt'},ExportOptionsPNG24:class{},PDFSaveOptions:class{},PDFCompatibility:{ACROBAT7:'7'},ExportType:{PNG24:'PNG24'}});
function simulate(command, args) {
  assert.equal(command,'osascript');
  assert.equal(args.length,1);
  const runner=safePath(args[0]);
  assert.ok(runner.startsWith(temp+'/') && runner.endsWith('.scpt'));
  const native=fs.readFileSync(runner,'utf8');
  const jsx=safePath(native.match(/do javascript of file "([^"]+)"/)[1]);
  assert.equal(path.dirname(jsx),path.dirname(runner)); assert.match(jsx,/\/script-[a-f0-9-]+\.jsx$/);
  const script=fs.readFileSync(jsx,'utf8');
  const commandFile=path.join(root,'switch-to-master');
  const event={type:'simulated-native',jsxSha256:createHash('sha256').update(script).digest('hex'),document:app.activeDocument.fullName.fsName,
    codePath: script.includes('var result = {\n      fileName:') ? 'get_document_info' :
      script.includes('var batch = modifyObjectOperations(') ? 'modify_object' :
      script.includes('doc.saveAs(outFile, pdfOpts)') ? 'export_pdf' :
      script.includes('doc.exportFile(file, ExportType.PNG24') ? 'export' :
      script.includes('app.open(file)') ? 'open_document' : 'identity-or-preflight'};
  // Switch only once the original business JSX reaches its native boundary.
  // A separate earlier identity probe can therefore pass on the work copy.
  if (originalExists(commandFile) && event.codePath==='modify_object') app.documents[0].activate();
  if (originalExists(path.join(root,'hide-target')) && event.codePath==='modify_object') app.activeDocument.pageItems[0].hidden=true;
  event.document=app.activeDocument.fullName.fsName;
  record(event);
  vm.runInContext(script,ctx,{filename:'synthetic-illustrator.jsx',timeout:2000});
  if (originalExists(path.join(root,'lose-result')) && event.codePath==='modify_object') {
    const resultFile=safePath(JSON.parse(script.match(/var RESULT_PATH = (".*?");/)[1]));
    assert.ok(resultFile.startsWith(temp+'/'));fs.unlinkSync(resultFile);
    record({type:'lost-result',codePath:event.codePath});
  }
}
cp.execFile = (command,args,options,callback) => {
  setImmediate(()=>{try{simulate(command,args);}catch(error){record({type:/^PRODUCT_/.test(error?.message??'')?'script-guard-rejection':'simulator-failure',message:String(error)});callback(error,'','offline boundary failed');return;} callback(null,'','');});
  return {kill(){throw new Error('untracked child kill attempted');}};
};
for (const key of ['spawn','spawnSync','exec','execSync','execFileSync','fork']) cp[key]=()=>{throw new Error('OFFLINE_NATIVE_DENIED');};
syncBuiltinESMExports();
