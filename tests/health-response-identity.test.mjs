import assert from 'node:assert/strict';
import test from 'node:test';
import {pageHarness,deferred,response,valid} from './health-page-harness.mjs';

const A='def fixture_a(): return 7';
const B='def fixture_b(): return 8';
const flush=()=>Promise.resolve();

test('editing code immediately removes old score/share and an old success never reappears, including A-B-A',async()=>{
  for(const aba of [false,true]){
    const wait=deferred();let calls=0;const h=pageHarness(()=>++calls===1?Promise.resolve(response()):wait.promise);
    try{
      h.code(A);await h.submit();assert.equal(h.score(),100);
      h.code(B);assert.equal(h.score(),undefined);assert.ok(!h.text().includes(h.t('health.shareTitle')));
      const pending=h.startSubmit();h.code(A);if(aba)h.code(B);
      wait.resolve(response(99));await pending;h.render();assert.equal(h.score(),undefined);assert.equal(calls,2);
    }finally{h.close();}
  }
});

test('language edit invalidates pending response and a delayed old JSON cannot replace a newer score',async()=>{
  const json=deferred();let calls=0;const h=pageHarness(async()=>++calls===1?{ok:true,status:200,json:()=>json.promise}:response(88));
  try{
    h.code(A);const old=h.startSubmit();await flush();h.language('python');
    await h.submit();assert.equal(h.score(),88);
    json.resolve(valid(11));await old;h.render();assert.equal(h.score(),88);assert.equal(calls,2);
  }finally{h.close();}
});

test('old failure, rejected transport and malformed JSON cannot overwrite newer success or enable email gate',async()=>{
  for(const kind of ['403','410','reject','json']){
    const wait=deferred();let calls=0;const h=pageHarness(()=>++calls===1?wait.promise:Promise.resolve(response(91)));
    try{
      h.code(A);const old=h.startSubmit();h.code(B);await h.submit();
      if(kind==='reject')wait.reject(Error('PRIVATE'));
      else if(kind==='json')wait.resolve({ok:true,status:200,json:async()=>{throw Error('PRIVATE');}});
      else wait.resolve({ok:false,status:Number(kind)});
      await old;h.render();assert.equal(h.score(),91);assert.equal(h.find('input'),undefined);
      assert.equal(h.all().some(n=>n?.props?.role==='alert'),false);assert.equal(calls,2);
    }finally{h.close();}
  }
});

test('new submissions are monotonically distinct even with identical code and reversed completion',async()=>{
  const one=deferred(),two=deferred();let calls=0;const h=pageHarness(()=>++calls===1?one.promise:two.promise);
  try{
    h.code(A);const p1=h.startSubmit();const p2=h.startSubmit();
    two.resolve(response(92));await p2;h.render();one.resolve(response(1));await p1;h.render();assert.equal(h.score(),92);
  }finally{h.close();}
});

test('JSON rejection after editing stays obsolete and obsolete403 never reads its body',async()=>{
  const body=deferred();let calls=0;const h=pageHarness(async()=>++calls===1?{ok:true,status:200,json:()=>body.promise}:response(96));
  try{
    h.code(A);const old=h.startSubmit();await flush();h.code(B);await h.submit();
    body.reject(Error('PRIVATE JSON'));await old;h.render();assert.equal(h.score(),96);
    assert.equal(h.all().some(n=>n?.props?.role==='alert'),false);
  }finally{h.close();}
  const transport=deferred();const denied=pageHarness(()=>transport.promise);
  try{
    denied.code(A);const old=denied.startSubmit();denied.code(B);
    transport.resolve({ok:false,status:403,json(){assert.fail('stale403 body read');}});
    await old;denied.render();assert.equal(denied.find('input'),undefined);assert.equal(denied.score(),undefined);
  }finally{denied.close();}
});

test('unmount fences delayed fetch, JSON and clipboard callbacks without post-unmount state writes',async()=>{
  for(const kind of ['fetch','json','clipboard']){
    const wait=deferred();const h=pageHarness(kind==='fetch'?()=>wait.promise:kind==='json'?async()=>({ok:true,status:200,json:()=>wait.promise}):async()=>response(),{clipboard:()=>wait.promise});
    try{
      h.code(A);let pending;if(kind==='clipboard'){await h.submit();pending=h.copy();}else pending=h.startSubmit();
      await flush();h.unmount();wait.resolve(kind==='fetch'?response():kind==='json'?valid():undefined);await pending;
      h.runTimers();assert.equal(h.writesAfterUnmount(),0);
    }finally{h.close();}
  }
});

test('clipboard completion and its old timer do not relabel an edited or newer result',async()=>{
  const clip=deferred();const h=pageHarness(async()=>response(),{clipboard:()=>clip.promise});
  try{
    h.code(A);await h.submit();const oldCopy=h.copy();h.code(B);clip.resolve();await oldCopy;h.render();
    await h.submit();assert.ok(!h.text().includes(h.t('health.shareCopied')));
    const current=h.copy();await current;h.render();assert.ok(h.text().includes(h.t('health.shareCopied')));
    h.code(A);h.runTimers();assert.equal(h.score(),undefined);
  }finally{h.close();}
});

test('email transport is single-flight, blocks edits and duplicate synchronous submits until it finishes',async()=>{
  const wait=deferred();const calls=[];const h=pageHarness(async url=>{calls.push(url);return url.endsWith('/session')?wait.promise:{ok:true,status:202};},{verified:false});
  try{
    h.code(A);h.email();const first=h.startSubmit();const duplicate=h.startSubmit();
    assert.equal(h.find('textarea').props.disabled,true);assert.equal(h.find('select').props.disabled,true);
    assert.equal(h.find('input').props.disabled,true);h.code(B);h.language('python');h.email('other@example.invalid');
    assert.equal(h.find('textarea').props.value,A);assert.equal(h.find('select').props.value,'pinescript');
    assert.equal(h.find('input').props.value,'fixture@example.invalid');
    wait.resolve({ok:true,status:201});await Promise.all([first,duplicate]);h.render();
    assert.deepEqual(calls,['/api/eligibility/session','/api/eligibility/email/request']);
    assert.ok(h.text().includes(h.t('health.verificationRequested')));
    h.email('other@example.invalid');assert.ok(!h.text().includes(h.t('health.verificationRequested')));
    assert.equal(h.score(),undefined);
  }finally{h.close();}
});
