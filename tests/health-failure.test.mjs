import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mapHealthFailureKey} from '../app/health-check/health-failure.ts';
import {messages} from '../app/i18n/messages.ts';

test('Health failures map only explicit statuses to closed keys',()=>{
  for(const[status,key]of [[401,'verificationRequired'],[403,'notEligible'],[409,'busy'],[429,'limitReached'],
    [400,'requestRejected'],[413,'requestRejected'],[415,'requestRejected']]){
    assert.equal(mapHealthFailureKey(status),'health.'+key);
  }
  for(const status of [null,undefined,NaN,Infinity,-Infinity,0,-1,200,201,402,404,422,500,503,504,'403',{},true]){
    assert.equal(mapHealthFailureKey(status),'health.analysisUnavailable');
  }
});

test('Five new messages exist in FR/EN and ten locales use the real EN fallback',()=>{
  const keys=['analysisUnavailable','verificationRequired','busy','limitReached','requestRejected'].map(k=>'health.'+k);
  assert.equal(messages.fr[keys[0]],'La demande n’a pas pu aboutir. Aucun nouveau score n’est disponible.');
  assert.equal(messages.en[keys[0]],'The request could not be completed. No new score is available.');
  for(const key of keys){
    assert.ok(messages.fr[key]);assert.ok(messages.en[key]);
    for(const[locale,values]of Object.entries(messages)){
      if(['fr','en'].includes(locale))continue;
      assert.equal(values[key],undefined);
      assert.equal(values[key]??messages.en[key]??messages.fr[key]??key,messages.en[key]);
    }
  }
  const provider=readFileSync(new URL('../app/i18n/I18nProvider.tsx',import.meta.url),'utf8');
  assert.match(provider,/localeMessages\[key\]\s*\?\?\s*messages\.en\[key\]\s*\?\?\s*messages\.fr\[key\]/);
});

test('Health UI rejects raw diagnostic text and clears previous results before requests',()=>{
  const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(source,/err\.message|detail\??\.message|HTTP \$\{resp\.status\}/);
  assert.match(source,/if \(!resp\.ok\)\s*\{\s*setError\(t\(mapHealthFailureKey\(resp\.status\)\)\);\s*setState\("error"\);\s*return;/);
  assert.equal((source.match(/setError\(t\(mapHealthFailureKey\(null\)\)\)/g)??[]).length,2);
  assert.ok(source.indexOf('setResult(null)')<source.indexOf('await requestEmailVerification()'));
  assert.ok(source.indexOf('setResult(null)')<source.indexOf('await fetch("/api/health-check"'));
});
