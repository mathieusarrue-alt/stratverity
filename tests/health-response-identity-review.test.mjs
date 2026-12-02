import assert from 'node:assert/strict';
import test from 'node:test';
import {pageHarness,deferred,response} from './health-page-harness.mjs';

const A='def review_a(): return []';
const B='def review_b(): return []';
const alertCount=h=>h.all().filter(n=>n?.props?.role==='alert').length;

test('review: JSON rejection after edit alone stays idle, without a new submission or automatic retry',async()=>{
  const body=deferred();let calls=0,bodyCalls=0;
  const h=pageHarness(async()=>{calls++;return{ok:true,status:200,json(){bodyCalls++;return body.promise;}};});
  try{
    h.code(A);const pending=h.startSubmit();await Promise.resolve();
    assert.equal(bodyCalls,1);h.code(B);body.reject(Error('PRIVATE OLD JSON'));
    await pending;h.render();
    assert.equal(h.score(),undefined);assert.equal(alertCount(h),0);
    assert.ok(!h.text().includes(h.t('health.analyzing')));
    assert.ok(!h.text().includes('PRIVATE OLD JSON'));assert.equal(calls,1);
  }finally{h.close();}
});

test('review: an obsolete decoded body is discarded before reading untrusted fields',async()=>{
  const body=deferred();let bodyCalls=0,fieldReads=0;
  const h=pageHarness(async()=>({ok:true,status:200,json(){bodyCalls++;return body.promise;}}));
  try{
    h.code(A);const pending=h.startSubmit();await Promise.resolve();
    assert.equal(bodyCalls,1);h.language('python');
    body.resolve({get score(){fieldReads++;throw Error('OBSOLETE BODY');}});
    await pending;h.render();
    assert.equal(fieldReads,0);assert.equal(h.score(),undefined);assert.equal(alertCount(h),0);
  }finally{h.close();}
});

test('review: inverse clipboard completions for different results cannot reset the current copied state',async()=>{
  const old=deferred(),current=deferred();let requests=0,copies=0;
  const h=pageHarness(async()=>response(++requests===1?98:87),{
    clipboard:()=>++copies===1?old.promise:current.promise,
  });
  try{
    h.code(A);await h.submit();const oldCopy=h.copy();
    h.code(B);await h.submit();assert.equal(h.score(),87);const currentCopy=h.copy();
    current.resolve();await currentCopy;h.render();
    assert.ok(h.text().includes(h.t('health.shareCopied')));
    old.resolve();await oldCopy;h.render();
    assert.equal(h.score(),87);assert.ok(h.text().includes(h.t('health.shareCopied')));
    h.runTimers();assert.ok(!h.text().includes(h.t('health.shareCopied')));
    assert.equal(h.score(),87);assert.equal(requests,2);assert.equal(copies,2);
  }finally{h.close();}
});

test('review: unmount ignores email acknowledgement but does not claim to cancel already initiated transport',async()=>{
  const session=deferred();const calls=[];
  const h=pageHarness(async url=>{
    calls.push(url);return url.endsWith('/session')?session.promise:{ok:true,status:202};
  },{verified:false});
  try{
    h.code(A);h.email();const pending=h.startSubmit();h.unmount();
    session.resolve({ok:true,status:201});await pending;
    assert.deepEqual(calls,['/api/eligibility/session','/api/eligibility/email/request']);
    assert.equal(h.writesAfterUnmount(),0);
  }finally{h.close();}
});
