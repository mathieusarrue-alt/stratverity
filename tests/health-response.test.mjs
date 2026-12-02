import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {parseHealthCheckResponse} from '../app/health-check/health-response.ts';

const valid = () => ({score:100, verdict:'Excellent', warnings:[], details:{malware:'CLEAN',static_checks:'basic'},cta:'Existing server CTA'});
const clone = value => JSON.parse(JSON.stringify(value));
const rejects = value => assert.throws(()=>parseHealthCheckResponse(value), {message:'Invalid Health response'});

test('Health decoder accepts real static backend outputs for four languages and all 101 score verdicts',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/health-response-contract.json',import.meta.url),'utf8'));
  assert.equal(fixture.schema,'health-response-contract@1');
  assert.equal(fixture.fixture_only,true);assert.equal(fixture.submitted_code_executed,false);
  assert.deepEqual(new Set(fixture.cases.map(item=>item.language)),new Set(['python','pinescript','mql4','mql5']));
  for(const item of fixture.cases){
    const before=clone(item.result);
    assert.strictEqual(parseHealthCheckResponse(item.result),item.result);
    assert.deepEqual(item.result,before);
  }
  assert.equal(fixture.verdicts.length,101);
  for(const item of fixture.verdicts){
    const value={...valid(),score:item.score,verdict:item.verdict};
    assert.strictEqual(parseHealthCheckResponse(value),value);
    for(const wrong of ['Excellent','Bon','Moyen','À vérifier','Critique'].filter(v=>v!==item.verdict)){
      rejects({...value,verdict:wrong});
    }
  }
});

test('Health decoder accepts exact server verdict boundaries and preserves payloads',()=>{
  for(const [score,verdict] of [[0,'Critique'],[29,'Critique'],[30,'À vérifier'],[49,'À vérifier'],[50,'Moyen'],
    [69,'Moyen'],[70,'Bon'],[79,'Bon'],[80,'Bon'],[89,'Bon'],[90,'Excellent'],[100,'Excellent']]){
    const value={...valid(),score,verdict};const before=clone(value);
    assert.strictEqual(parseHealthCheckResponse(value),value);
    assert.deepEqual(value,before);
  }
  const value=valid();value.warnings=Array(5).fill('Existing warning');
  value.details={malware:'SUSPICIOUS',static_checks:0,fails:2,warnings:3,has_data_source:false,
    scope:{free:[null,true,42,'text',{nested:'value'}]}};
  assert.deepEqual(parseHealthCheckResponse(value),value);
  value.details.malware='MALICIOUS';value.details.static_checks=Number.MAX_SAFE_INTEGER;
  assert.strictEqual(parseHealthCheckResponse(value),value);
});

test('Health decoder rejects absent/extra fields, wrong scores, verdicts and primitive types',()=>{
  for(const value of [null,undefined,[],true,false,100,'100',()=>{},new Date(),Object.create({score:100})])rejects(value);
  for(const field of Object.keys(valid())){const value=valid();delete value[field];rejects(value);}
  rejects({...valid(), extra:'not in contract'});
  for(const score of [-1,101,0.5,NaN,Infinity,-Infinity,'100',null,true,{},[]])rejects({...valid(),score});
  for(const verdict of ['Bon','excellent','Erreur',100,null,{},[]])rejects({...valid(),verdict});
  for(const cta of [null,100,{},[],true])rejects({...valid(),cta});
  for(const warnings of [null,{},'warning',[1],[null],Array(6).fill('x')])rejects({...valid(),warnings});
  rejects({...valid(),warnings:new Array(1)});
});

test('Health decoder checks required and optional existing detail fields without inventing scope',()=>{
  for(const details of [null,[],{},'details',new Date(),{malware:'CLEAN'},{static_checks:'basic'},
    {malware:'CLEAN',static_checks:'basic',other:true}])rejects({...valid(),details});
  for(const malware of ['clean','UNKNOWN',1,null,true,{}])rejects({...valid(),details:{...valid().details,malware}});
  for(const static_checks of [-1,0.5,NaN,Infinity,true,null,'1',Number.MAX_SAFE_INTEGER+1]){
    rejects({...valid(),details:{...valid().details,static_checks}});
  }
  for(const key of ['fails','warnings'])for(const count of [-1,0.5,'0',true,null,Infinity,Number.MAX_SAFE_INTEGER+1]){
    rejects({...valid(),details:{...valid().details,[key]:count}});
  }
  for(const has_data_source of [null,0,1,'true',{}])rejects({...valid(),details:{...valid().details,has_data_source}});
  for(const scope of [null,[],1,true,'scope',new Date()])rejects({...valid(),details:{...valid().details,scope}});
});

test('Health decoder rejects non-JSON direct values without mutation or coercion',()=>{
  for(const bad of [undefined,()=>{},Symbol('bad'),1n,NaN,Infinity,new Date(),new Map(),new Set()]){
    rejects({...valid(),details:{...valid().details,scope:{nested:bad}}});
  }
  const cycle={};cycle.self=cycle;rejects({...valid(),details:{...valid().details,scope:cycle}});
  const value=valid();Object.defineProperty(value.details,'hidden',{value:true});rejects(value);
  const getter=valid();let reads=0;Object.defineProperty(getter,'score',{enumerable:true,get(){reads++;return 100;}});
  rejects(getter);assert.equal(reads,0);
  const symbol=valid();symbol[Symbol('extra')]=true;rejects(symbol);
  const shared={plain:'value'};assert.ok(parseHealthCheckResponse({...valid(),details:{...valid().details,scope:{a:shared,b:shared}}}));
  rejects({...valid(),cta:'\ud800'});rejects({...valid(),warnings:['\udfff']});
  rejects({...valid(),details:{...valid().details,scope:{['\ud800']:'bad key'}}});
  assert.ok(parseHealthCheckResponse({...valid(),cta:'Texte français 🔍',warnings:['⚠️ Vérification']}));
  const before=clone(valid());Object.freeze(before.details);Object.freeze(before.warnings);Object.freeze(before);
  assert.strictEqual(parseHealthCheckResponse(before),before);
});

test('Health UI decodes successful JSON before rendering, sharing or downloading',()=>{
  const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8');
  assert.match(source,/const body = await resp\.json\(\);\s*if \(!isCurrent\(\)\) return;\s*const data = parseHealthCheckResponse\(body\);\s*setResult\(data\);\s*setState\("done"\)/);
  assert.doesNotMatch(source,/const data:\s*HealthCheckResponse\s*=\s*await resp\.json/);
  assert.match(source,/catch\s*\{\s*if \(!isCurrent\(\)\) return;\s*setError\(t\(mapHealthFailureKey\(null\)\)\)/);
  assert.match(source,/\{state === "done" && result &&/);
  assert.ok(source.indexOf('setResult(null)')<source.indexOf('await fetch("/api/health-check"'));
});
