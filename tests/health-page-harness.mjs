import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {requestHealthEmailVerification} from '../app/health-check/health-verification.ts';
import {mapHealthFailureKey} from '../app/health-check/health-failure.ts';
import {parseHealthCheckResponse} from '../app/health-check/health-response.ts';
import {messages} from '../app/i18n/messages.ts';

const require=createRequire(import.meta.url);
export const valid=(score=100)=>({score,verdict:score>=90?'Excellent':score>=70?'Bon':score>=50?'Moyen':score>=30?'À vérifier':'Critique',warnings:[],details:{malware:'CLEAN',static_checks:'basic'},cta:'fixture'});
export const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
export const response=(score=100)=>({ok:true,status:200,json:async()=>valid(score)});

// Transpile the actual component. Deterministic hook lifecycle and fake timers,
// no native browser/auth or real clipboard claims.
export function pageHarness(send,{locale='en',verified=true,clipboard=async()=>{}}={}){
  const original={fetch:global.fetch,window:global.window,navigator:Object.getOwnPropertyDescriptor(global,'navigator')};
  const timers=new Map();let timerId=0;
  global.fetch=send;global.window={location:{search:verified?'?email=verified':''},
    setTimeout(fn){timers.set(++timerId,fn);return timerId;},clearTimeout(id){timers.delete(id);}};
  Object.defineProperty(global,'navigator',{configurable:true,value:{clipboard:{writeText:clipboard}}});
  const hooks=[];let cursor=0,tree,alive=true,writesAfterUnmount=0;let effects=[];
  const react={
    useState(initial){const i=cursor++;if(!(i in hooks))hooks[i]=typeof initial==='function'?initial():initial;
      return[hooks[i],next=>{if(!alive)writesAfterUnmount++;hooks[i]=typeof next==='function'?next(hooks[i]):next;}];},
    useRef(initial){const i=cursor++;if(!(i in hooks))hooks[i]={current:initial};return hooks[i];},
    useEffect(effect,deps){const i=cursor++,old=hooks[i];if(!old||!deps||deps.some((x,j)=>!Object.is(x,old.deps[j]))){
      effects.push(()=>{old?.cleanup?.();hooks[i]={deps,cleanup:effect()};});}},
    useMemo(fn){return fn();},useSyncExternalStore:(_subscribe,snapshot)=>snapshot(),
  };
  const translate=key=>messages[locale][key]??messages.en[key]??messages.fr[key]??key;
  const source=readFileSync(new URL('../app/health-check/page.tsx',import.meta.url),'utf8')
    .replace('process.env.NEXT_PUBLIC_FREE_ELIGIBILITY_ENABLED === "true"','true');
  const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,
    target:ts.ScriptTarget.ES2022}}).outputText;
  const module={exports:{}};
  const mocks={'react':react,'next/link':{default:'a'},'../i18n/I18nProvider':{useI18n:()=>({locale,t:translate})},
    './health-failure':{mapHealthFailureKey},'./health-response':{parseHealthCheckResponse},
    './health-verification':{requestHealthEmailVerification}};
  new Function('require','module','exports',output)(name=>name.endsWith('.module.css')?{default:{}}:mocks[name]??require(name),module,module.exports);
  const all=node=>node==null||typeof node==='boolean'?[]:Array.isArray(node)?node.flatMap(all)
    :[node,...(node?.props?.children!==undefined?all(node.props.children):[])];
  const render=()=>{if(!alive)return;cursor=0;tree=module.exports.default();const pending=effects;effects=[];pending.forEach(fn=>fn());};render();
  const find=type=>all(tree).find(node=>node?.type===type);
  const text=node=>all(node).filter(x=>typeof x==='string').join(' ');
  const unmount=()=>{if(!alive)return;alive=false;for(const hook of hooks)hook?.cleanup?.();};
  return{render,find,all:()=>all(tree),t:translate,text:()=>text(tree),
    score:()=>all(tree).find(n=>n?.props?.score!==undefined)?.props.score,
    writesAfterUnmount:()=>writesAfterUnmount,
    code(value='def fixture(): return 7'){find('textarea').props.onChange({target:{value}});render();},
    language(value){find('select').props.onChange({target:{value}});render();},
    email(value='fixture@example.invalid'){all(tree).find(n=>n?.props?.id==='health-email').props.onChange({target:{value}});render();},
    startSubmit(){const pending=find('form').props.onSubmit({preventDefault(){}});render();return pending;},
    async submit(){await this.startSubmit();render();},
    copy(){const button=all(tree).find(n=>n?.type==='button'&&text(n).includes(translate('health.shareCopy')));const pending=button.props.onClick();render();return pending;},
    runTimers(){const pending=[...timers.values()];timers.clear();pending.forEach(fn=>fn());render();},
    unmount,
    close(){unmount();global.fetch=original.fetch;global.window=original.window;
      if(original.navigator)Object.defineProperty(global,'navigator',original.navigator);else delete global.navigator;},
  };
}
