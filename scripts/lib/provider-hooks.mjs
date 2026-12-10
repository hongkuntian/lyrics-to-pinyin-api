// Diagnostic seams for scripts and tests; production never loads this module.
// Install before the first import of any api/ module: ESM resolves a static
// graph before evaluating it, so callers import api/ modules dynamically.
//   node-fetch            -> cassette-fetch.mjs (live, record or replay)
//   lyric-selection.js    -> selection-trace.mjs (records each pairwise choice)
//   node:crypto in api/   -> content-digests.mjs (maps lyric-content digests on replay)
import {registerHooks} from 'node:module';

const fetchShim=new URL('./cassette-fetch.mjs',import.meta.url).href;
const selectionShim=new URL('./selection-trace.mjs',import.meta.url).href;
const selectionModule=new URL('../../api/utils/lyric-selection.js',import.meta.url).href;
const digestShim=new URL('./content-digests.mjs',import.meta.url).href;
// Backend modules of any checkout (benchmark baselines too), never dependencies.
const backendModule=url=>typeof url==='string'&&url.includes('/api/')&&!url.includes('/node_modules/');
let installed=false;

export function installProviderHooks() {
 if(installed)return;
 installed=true;
 registerHooks({resolve(specifier,context,nextResolve) {
  const result=nextResolve(specifier,context);
  if(specifier==='node-fetch'&&context.parentURL!==fetchShim)return {...result,url:fetchShim,shortCircuit:true};
  if(result.url===selectionModule&&context.parentURL!==selectionShim)return {...result,url:selectionShim,shortCircuit:true};
  if(result.url==='node:crypto'&&backendModule(context.parentURL))return {url:digestShim,format:'module',shortCircuit:true};
  return result;
 }});
}
