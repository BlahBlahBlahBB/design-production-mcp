import {executeNative} from '/private/tmp/r6b-core/dist/src/executor/native-execution.js';
import {trackNativeRequest} from '/private/tmp/r6b-core/dist/src/executor/native-receipts.js';
const samples={generic:[],managed:[]};
for(let n=0;n<10;n++)for(const mode of ['generic','managed']){
 const run=()=>executeNative(async d=>({command:process.execPath,args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(d.directory)}+'/result.final',JSON.stringify({version:1,callId:${JSON.stringify(d.callId)},dispatchId:${JSON.stringify(d.dispatchId)},type:'returned',payload:{success:true},final:true}))`]}),1000);
 const start=performance.now();if(mode==='managed')await trackNativeRequest('fixture',run);else await run();samples[mode].push(performance.now()-start);
}
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];console.log(JSON.stringify({category:'OFFLINE_NATIVE_TRANSPORT_FIXTURE_NOT_ILLUSTRATOR',samples,medianGenericMs:median(samples.generic),medianManagedMs:median(samples.managed),medianDifferenceMs:median(samples.managed)-median(samples.generic)},null,2));
