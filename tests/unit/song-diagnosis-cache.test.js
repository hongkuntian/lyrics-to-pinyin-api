// diagnose-song reads production's cache and drops its writes
// (scripts/lib/song-diagnosis.mjs readOnlyCache).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readOnlyCache} from '../../scripts/lib/song-diagnosis.mjs';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';

const GATE='lyrics:musicbrainz:request-gate';
// Upstash's answers: NX refuses a key that is present.
function upstash(store) {
 return class {
  async get(key){return store.get(key)??null;}
  async set(key,value,options){if(options?.nx&&store.has(key))return null;store.set(key,value);return 'OK';}
  async setex(key,_,value){store.set(key,value);return 'OK';}
  async eval(){return 1;}
 };
}

test('writes answer as production\'s Redis wrapper answers them and are dropped',async()=>{
 // Production writes the MusicBrainz gate without expiry, so the key is held.
 const store=new Map([[GATE,'1']]);
 const production=createRedisFromEnv({LYRICA_CACHE_KV_REST_API_URL:'u',LYRICA_CACHE_KV_REST_API_TOKEN:'t'},upstash(new Map(store)));
 const cache=readOnlyCache(async key=>store.get(key)??null);
 const gate=[GATE,'1',{nx:true,px:1050}];
 assert.equal(await cache.set(...gate),await production.set(...gate));
 assert.equal(await cache.set(...gate),'OK');
 assert.deepEqual(Object.keys(cache).filter(name=>name!=='writes').sort(),Object.keys(production).sort());
 assert.equal(await cache.setex('k',60,'v'),'OK');
 assert.equal(await cache.eval('script',['k'],[]),1);
 assert.equal(await cache.get(GATE),'1');
 assert.deepEqual(cache.writes.map(w=>w.op),['set','set','setex','eval']);
 assert.deepEqual([...store],[[GATE,'1']]);
});

test('a failed cache read reaches production\'s cache logger without the response it quoted',async t=>{
 const {getCached}=await import('../../api/utils/cache.js');
 const line='夜里的风吹散了你的名字';
 const warnings=[],warn=console.warn;console.warn=(...args)=>warnings.push(args.map(String).join(' '));t.after(()=>{console.warn=warn;});
 const failing=Object.assign(new Error(`<html><p>${line}</p></html>`),{name:'UpstashError',status:502});
 const cache=readOnlyCache(async()=>{throw failing;});
 assert.equal(await getCached(cache,'lyrics:response:x'),null);
 assert.ok(warnings.length,'production logs the failure');
 assert.ok(!warnings.join('\n').includes(line.slice(0,4)),warnings.join('\n'));
 assert.match(warnings.join('\n'),/cache read failed \(UpstashError 502\)/);
});
