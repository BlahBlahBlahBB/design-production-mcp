import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {SCRIPT_CLASSIFIER_JSX} from '../src/illustrator/core/ie3jp/tools/typography-script-rules.js';
const source=readFileSync(new URL('../../src/illustrator/core/ie3jp/tools/typography-core.ts',import.meta.url),'utf8');
const jsx=source.split('const writeJsx = `')[1].split('`;')[0].replace('${SCRIPT_CLASSIFIER_JSX}',SCRIPT_CLASSIFIER_JSX);
function invoke(character:Record<string,unknown>,stale:boolean,characterFault=false){
 let under=true,strike=false;
 const attrs:any={};Object.defineProperties(attrs,{underline:{get:()=>under,set:(v:boolean)=>{if(v || !stale)under=v;}},strikeThrough:{get:()=>strike,set:(v:boolean)=>{strike=v;if(v)under=false;}}});
 const charAttrs=characterFault?Object.defineProperty({strikeThrough:false},'underline',{get:()=>true,set:()=>{}}):attrs;
 const item={typename:'Story',textRange:{characterAttributes:attrs,contents:'AB'},characters:[{characterAttributes:charAttrs},{characterAttributes:charAttrs}],paragraphs:[{paragraphAttributes:{}}]};
 let result:any;runInNewContext('(function(){'+jsx+'})()', {preflightChecks:()=>null,readParamsFile:()=>({all_stories:true,character}),PARAMS_PATH:'',RESULT_PATH:'',app:{activeDocument:{stories:[item]}},writeResultFile:(_:unknown,r:any)=>{result=r;},jsonStringify:JSON.stringify});return result;
}
test('typography final proof supersedes stale intermediate range mismatch after later setters',()=>{const r=invoke({underline:false,strike_through:true},true);assert.equal(r.success,true);assert.equal(r.results[0].intermediate_character_evidence.failed_properties[0].property,'underline');assert.ok(r.results[0].verified_properties.every((x:any)=>x.matches&&x.characters_checked===2));});
test('typography final mismatch remains unsuccessful with complete intermediate evidence',()=>{const r=invoke({underline:false},true);assert.equal(r.success,false);assert.equal(r.results[0].failed_properties[0].code,'READBACK_MISMATCH');});
test('typography final verification detects character disagreement despite successful range setter',()=>{const r=invoke({underline:false},false,true);assert.equal(r.success,false);assert.equal(r.results[0].failed_properties[0].character_mismatches,2);});
test('typography supported boolean combination verifies range and all characters',()=>{assert.equal(invoke({underline:false,strike_through:true},false).success,true);});
