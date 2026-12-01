import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {messages} from '../app/i18n/messages.ts';
import {parseHealthCheckResponse} from '../app/health-check/health-response.ts';

const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8');

test('Pine language selection is a static scan label, not a compilation or version verdict',()=>{
  assert.match(source,/if \(language === "pinescript"\) return "Pine Script static code scan"/);
  assert.doesNotMatch(source,/Verified Pine Script|v5 ready/);
});

test('Health audit description distinguishes a code diagnostic from a backtest in FR/EN',()=>{
  assert.equal(messages.fr['health.auditDescription'],'Ce diagnostic de code n’est pas un backtest. Choisissez un périmètre d’audit pour consulter les analyses disponibles.');
  assert.equal(messages.en['health.auditDescription'],'This code diagnostic is not a backtest. Choose an audit scope to see the available analyses.');
  for(const locale of ['fr','en'])assert.doesNotMatch(messages[locale]['health.auditDescription'],/49|19|€|%|profit|return|rendement/);
});

test('Health description uses the actual English fallback for all ten remaining locales',()=>{
  const remaining=Object.entries(messages).filter(([locale])=>!['fr','en'].includes(locale));
  assert.equal(remaining.length,10);
  for(const[,values]of remaining){
    assert.equal(values['health.auditDescription'],undefined);
    assert.equal(values['health.auditDescription']??messages.en['health.auditDescription']??messages.fr['health.auditDescription'],messages.en['health.auditDescription']);
  }
  const provider=readFileSync(new URL('../app/i18n/I18nProvider.tsx',import.meta.url),'utf8');
  assert.match(provider,/localeMessages\[key\]\s*\?\?\s*messages\.en\[key\]\s*\?\?\s*messages\.fr\[key\]/);
});

test('Health UI renders only the local description and preserves its configurator CTA',()=>{
  assert.doesNotMatch(source,/result\.cta/);
  assert.match(source,/<p>\{t\("health\.auditDescription"\)\}<\/p>\s*<Link href="\/configure" className=\{styles\.ctaButton\}>\s*\{t\("health\.auditCta"\)\}/);
  assert.equal(messages.fr['health.auditCta'],"Passer à l'audit vérifiable dès 19 € HT");
  assert.equal(messages.en['health.auditCta'],'Continue to a verifiable audit from €19 excl. tax');
  assert.ok(source.indexOf('{state === "done" && result && (')<source.indexOf('health.auditDescription'));
});

test('Health API CTA stays required and accepted by the decoder for compatibility',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/health-response-contract.json',import.meta.url),'utf8'));
  for(const {result} of fixture.cases){
    assert.equal(typeof result.cta,'string');
    assert.strictEqual(parseHealthCheckResponse(result),result);
    const absent={...result};delete absent.cta;
    assert.throws(()=>parseHealthCheckResponse(absent),{message:'Invalid Health response'});
    assert.throws(()=>parseHealthCheckResponse({...result,cta:null}),{message:'Invalid Health response'});
  }
});
