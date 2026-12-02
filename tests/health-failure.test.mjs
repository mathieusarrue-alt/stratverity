import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mapHealthFailureKey} from '../app/health-check/health-failure.ts';
import {messages} from '../app/i18n/messages.ts';

test('Health failures map only explicit statuses to closed keys',()=>{
  for(const[status,key]of [[401,'verificationRequired'],[403,'notEligible'],[409,'busy'],[410,'resultExpired'],[429,'limitReached'],
    [400,'requestRejected'],[413,'requestRejected'],[415,'requestRejected']]){
    assert.equal(mapHealthFailureKey(status),'health.'+key);
  }
  for(const status of [null,undefined,NaN,Infinity,-Infinity,0,-1,200,201,402,404,422,500,503,504,
    '403','410','410 Gone',410.1,410n,new Number(410),{status:410},{code:410},[410],{},true,
    {valueOf(){throw new Error('must not coerce');}}]){
    assert.equal(mapHealthFailureKey(status),'health.analysisUnavailable');
  }
});

test('Six closed messages exist in FR/EN and ten locales use the real EN fallback',()=>{
  const keys=['analysisUnavailable','verificationRequired','busy','limitReached','requestRejected','resultExpired'].map(k=>'health.'+k);
  assert.equal(messages.fr[keys[0]],'La demande n’a pas pu aboutir. Aucun nouveau score n’est disponible.');
  assert.equal(messages.en[keys[0]],'The request could not be completed. No new score is available.');
  assert.equal(messages.fr['health.resultExpired'],'Le délai d’accès à ce résultat a expiré. Aucun nouveau score n’est disponible.');
  assert.equal(messages.en['health.resultExpired'],'The access period for this result has expired. No new score is available.');
  assert.equal(Object.keys(messages).filter(locale=>!['fr','en'].includes(locale)).length,10);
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

test('Expired result messages are safe local text and promise no new free analysis',()=>{
  for(const locale of ['fr','en']){
    const text=messages[locale]['health.resultExpired'];
    assert.doesNotMatch(text,/[<>\u0000-\u001f]|https?:\/\/|\{\w+\}/);
    assert.doesNotMatch(text,/retry|try again|free|gratuit|r[eé]essay|relanc/i);
  }
});

test('Actual submit handler ignores hostile 410 bodies, clears old scores and never retries',async()=>{
  const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8');
  const match=source.match(/const handleSubmit = async \(event: FormEvent<HTMLFormElement>\) => \{([\s\S]*?)\n  \};\s*\n\s*const shareText/);
  assert.ok(match,'extract the existing handler without rewriting its behavior');
  assert.doesNotMatch(match[1],/setTimeout|setInterval|queueMicrotask|handleSubmit\s*\(/);
  const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
  const handler=new AsyncFunction('event','isReady','setState','setError','setResult',
    'FREE_ELIGIBILITY_ENABLED','emailVerified','requestEmailVerification','fetch',
    't','mapHealthFailureKey','code','language','parseHealthCheckResponse',
    'reverificationRequired','setReverificationRequired','setVerificationSent',
    'verificationBusy','operation','setCopied','copyTimer',match[1]);
  for(const locale of Object.keys(messages)){
    const calls=[];let result={score:99};let error;let state;let bodyReads=0;
    const translate=key=>messages[locale][key]??messages.en[key]??messages.fr[key]??key;
    await handler({preventDefault(){calls.push('preventDefault');}},true,
      value=>{state=value;},value=>{error=value;},value=>{result=value;calls.push('clear');},
      false,false,()=>{assert.fail('expiration must not request eligibility');},
      async url=>{
        assert.equal(result,null);assert.equal(url,'/api/health-check');calls.push('fetch');
        return {ok:false,status:410,
          json(){bodyReads++;throw new Error('<script>secret diagnostic</script>');},
          text(){bodyReads++;return 'Free retry available: secret diagnostic';}};
      },translate,mapHealthFailureKey,'synthetic source text','python',
      ()=>{assert.fail('an expired result must never reach the score decoder');},false,
      ()=>assert.fail('410 must not offer reverification'),()=>assert.fail('410 must not offer a new email'),
      {current:false},{current:0},()=>{},{current:null});
    await Promise.resolve();
    assert.deepEqual(calls,['preventDefault','clear','fetch']);
    assert.equal(bodyReads,0);assert.equal(result,null);assert.equal(state,'error');
    assert.equal(error,locale==='fr'?messages.fr['health.resultExpired']:messages.en['health.resultExpired']);
  }
});

test('Health UI rejects raw diagnostic text and clears previous results before requests',()=>{
  const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(source,/err\.message|detail\??\.message|HTTP \$\{resp\.status\}/);
  assert.match(source,/if \(!resp\.ok\)\s*\{[\s\S]*?setError\(t\(mapHealthFailureKey\(resp\.status\)\)\);\s*\}\s*setState\("error"\);\s*return;/);
  assert.equal((source.match(/setError\(t\(mapHealthFailureKey\(null\)\)\)/g)??[]).length,1);
  assert.match(source,/catch\s*\{\s*if \(!isCurrent\(\)\) return;\s*setError\(t\("health.verificationUnavailable"\)\)/);
  assert.ok(source.indexOf('setResult(null)')<source.indexOf('await requestHealthEmailVerification('));
  assert.ok(source.indexOf('setResult(null)')<source.indexOf('await fetch("/api/health-check"'));
});
