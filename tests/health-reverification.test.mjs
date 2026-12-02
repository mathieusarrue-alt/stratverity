import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {requestHealthEmailVerification} from '../app/health-check/health-verification.ts';
import {mapHealthFailureKey} from '../app/health-check/health-failure.ts';
import {parseHealthCheckResponse} from '../app/health-check/health-response.ts';
import {messages} from '../app/i18n/messages.ts';

import {pageHarness} from './health-page-harness.mjs';
const EMAIL='fixture@example.invalid';
const valid=()=>({score:100,verdict:'Excellent',warnings:[],details:{malware:'CLEAN',static_checks:'basic'},cta:'fixture'});
const hostile=status=>({status,ok:status>=200&&status<300,
  json(){assert.fail('verification/error body must not be read');},text(){assert.fail('no server diagnostic');}});

test('explicit initial mode uses exact session201 then email202; reverify uses only current-session email202',async()=>{
  for(const mode of ['initial','reverify']){
    const calls=[];
    assert.equal(await requestHealthEmailVerification(mode,EMAIL,async(url,init)=>{
      calls.push(url);assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin');
      assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
      assert.deepEqual(init.headers,{'Content-Type':'application/json'});
      assert.deepEqual(JSON.parse(init.body),url.endsWith('/session')?{}:{email:EMAIL});
      return hostile(url.endsWith('/session')?201:202);
    }),undefined); // 202 is not an eligibility object.
    assert.deepEqual(calls,mode==='initial'?['/api/eligibility/session','/api/eligibility/email/request']:['/api/eligibility/email/request']);
  }
});

test('reverify never rotates session, retries or falls back on refusal, redirects or network error',async()=>{
  for(const status of [200,201,204,301,302,400,401,403,410,429,500,503,'202',null]){
    let calls=0;
    await assert.rejects(requestHealthEmailVerification('reverify',EMAIL,async url=>{
      calls++;assert.equal(url,'/api/eligibility/email/request');return hostile(status);
    }),{message:'Health verification unavailable'});
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(requestHealthEmailVerification('reverify',EMAIL,async()=>{calls++;throw Error('SECRET');}),
    {message:'Health verification unavailable'});
  assert.equal(calls,1);
});

test('initial mode stops before email unless session is exactly201 and never repeats a failed email',async()=>{
  for(const status of [200,202,401,403,500]){
    const urls=[];
    await assert.rejects(requestHealthEmailVerification('initial',EMAIL,async url=>{urls.push(url);return hostile(status);}),
      {message:'Health verification unavailable'});
    assert.deepEqual(urls,['/api/eligibility/session']);
  }
  const urls=[];
  await assert.rejects(requestHealthEmailVerification('initial',EMAIL,async url=>{
    urls.push(url);return hostile(url.endsWith('/session')?201:403);
  }),{message:'Health verification unavailable'});
  assert.deepEqual(urls,['/api/eligibility/session','/api/eligibility/email/request']);
});

test('missing or malformed modes and empty email refuse before any request without coercion',async()=>{
  for(const mode of [undefined,null,true,false,0,{},[],['reverify'],'REVERIFY','unknown',
    {toString(){assert.fail('mode coercion');}}]){
    await assert.rejects(requestHealthEmailVerification(mode,EMAIL,async()=>assert.fail('network')),
      {message:'Health verification unavailable'});
  }
  for(const email of [null,undefined,{},[],false,'','  ']){
    await assert.rejects(requestHealthEmailVerification('reverify',email,async()=>assert.fail('network')),
      {message:'Health verification unavailable'});
  }
});

test('401/403 override the URL hint with neutral manual verification, clear the old score and never auto-request',async()=>{
  for(const status of [401,403]){
    const calls=[];let health=0;
    const h=pageHarness(async(url,init)=>{
      calls.push(url);
      if(url==='/api/health-check')return ++health===1?{ok:true,status:200,json:async()=>valid()}:hostile(status);
      assert.equal(url,'/api/eligibility/email/request');assert.equal(init.credentials,'same-origin');return hostile(202);
    });
    try{
      h.code();await h.submit();assert.ok(h.all().some(n=>n?.props?.score===100));
      await h.submit();assert.equal(h.all().some(n=>n?.props?.score!==undefined),false);
      assert.ok(h.all().some(n=>n?.props?.id==='health-email'));
      assert.ok(h.text().includes(h.t('health.reverificationRequired')));
      assert.ok(!h.text().includes(h.t('health.verificationReturn')));
      assert.doesNotMatch(h.text(),/expired|already used|free diagnostic is ready/i);
      assert.deepEqual(calls,['/api/health-check','/api/health-check']);
      h.email();await h.submit();await Promise.resolve();
      assert.deepEqual(calls,['/api/health-check','/api/health-check','/api/eligibility/email/request']);
      assert.ok(h.text().includes(h.t('health.verificationRequested')));
      assert.equal(h.all().some(n=>n?.props?.score!==undefined),false);
    }finally{h.close();}
  }
});

test('React initial action explicitly requests session then email; confirmation return still requires manual code submission',async()=>{
  const calls=[];
  const initial=pageHarness(async url=>{calls.push(url);return hostile(url.endsWith('/session')?201:202);},{verified:false});
  try{
    initial.code();initial.email();await initial.submit();await Promise.resolve();
    assert.deepEqual(calls,['/api/eligibility/session','/api/eligibility/email/request']);
    assert.ok(initial.text().includes(initial.t('health.verificationRequested')));
  }finally{initial.close();}
  const confirmed=pageHarness(async url=>{calls.push(url);assert.equal(url,'/api/health-check');return{ok:true,status:200,json:async()=>valid()};});
  try{
    assert.equal(calls.length,2);confirmed.code();assert.equal(calls.length,2);
    await confirmed.submit();assert.equal(calls.length,3);assert.ok(confirmed.all().some(n=>n?.props?.score===100));
  }finally{confirmed.close();}
});

test('410 clears results without enabling reverification or issuing email/session/automatic retries',async()=>{
  let calls=0;
  const h=pageHarness(async url=>{assert.equal(url,'/api/health-check');calls++;
    return calls===1?{ok:true,status:200,json:async()=>valid()}:hostile(410);});
  try{
    h.code();await h.submit();await h.submit();await Promise.resolve();
    assert.equal(calls,2);assert.equal(h.all().some(n=>n?.props?.score!==undefined),false);
    assert.equal(h.all().some(n=>n?.props?.id==='health-email'),false);
    assert.ok(h.text().includes(h.t('health.resultExpired')));
    assert.ok(!h.text().includes(h.t('health.reverificationRequired')));
  }finally{h.close();}
});

test('verification failure stays local, closed and never triggers Health or session fallback',async()=>{
  let calls=0;
  const h=pageHarness(async url=>{calls++;
    if(url==='/api/health-check')return hostile(403);
    assert.equal(url,'/api/eligibility/email/request');throw Error('PRIVATE DIAGNOSTIC');});
  try{
    h.code();await h.submit();h.email();await h.submit();await Promise.resolve();
    assert.equal(calls,2);assert.ok(h.text().includes(h.t('health.verificationUnavailable')));
    assert.doesNotMatch(h.text(),/PRIVATE DIAGNOSTIC/);
  }finally{h.close();}
});

test('new closed verification copy uses FR/EN and actual EN fallback without private browser persistence',()=>{
  const keys=['reverificationRequired','verificationReturn','verificationRequested','verificationUnavailable'].map(k=>'health.'+k);
  for(const key of keys){
    assert.ok(messages.fr[key]);assert.ok(messages.en[key]);
    for(const [locale,values]of Object.entries(messages))if(!['fr','en'].includes(locale)){
      assert.equal(values[key],undefined);assert.equal(values[key]??messages.en[key]??messages.fr[key],messages.en[key]);
    }
  }
  for(const locale of ['fr','en'])assert.doesNotMatch(messages[locale]['health.reverificationRequired'],/expir|gratuit|free|eligible/i);
  for(const name of ['page.tsx','health-verification.ts']){
    const source=readFileSync(new URL('../app/health-check/'+name,import.meta.url),'utf8');
    assert.doesNotMatch(source,/localStorage|sessionStorage/);
  }
  const provider=readFileSync(new URL('../app/i18n/I18nProvider.tsx',import.meta.url),'utf8');
  assert.match(provider,/localeMessages\[key\]\s*\?\?\s*messages\.en\[key\]\s*\?\?\s*messages\.fr\[key\]/);
});
