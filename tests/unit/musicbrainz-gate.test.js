// The MusicBrainz rate gate through production's Redis wrapper and Upstash's own
// client, over an in-memory Redis that keeps NX, PX and PTTL. Two imports of the
// discovery module stand for two serverless instances: each has its own process
// gate and both share the Redis lease.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';
import {cacheUnavailable} from '../../api/utils/cache.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {recording,discoveryFixture} from '../helpers/artist-discovery.js';

const target=spotifySearchRequest(recording);
const env={LYRICA_CACHE_KV_REST_API_URL:'https://kv.unit',LYRICA_CACHE_KV_REST_API_TOKEN:'fixture'};
const OLD_GATE='lyrics:musicbrainz:request-gate';

function memoryRedis(t,entries=[]) {
 const store=new Map(entries),sent=[],grants=[],fetch=globalThis.fetch;t.after(()=>{globalThis.fetch=fetch;});
 const live=key=>{const e=store.get(key);if(e&&e.expiresAt<=Date.now())store.delete(key);return store.get(key);};
 const run=([name,key,value,...options])=>{
  sent.push([name,key,value,...options].filter(v=>v!==undefined));
  if(name==='pttl'){const e=live(key);return !e?-2:e.expiresAt===Infinity?-1:e.expiresAt-Date.now();}
  if(name!=='set')throw new Error('unexpected command '+name);
  const nx=options.includes('nx'),px=options.indexOf('px');
  if(nx&&live(key))return null;
  store.set(key,{value,expiresAt:px<0?Infinity:Date.now()+Number(options[px+1])});grants.push({key,at:Date.now()});
  return 'OK';
 };
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body),pipeline=new URL(url).pathname.endsWith('/pipeline');
  const answer=command=>({result:run(command)});
  return new Response(JSON.stringify(pipeline?body.map(answer):answer(body)),{status:200});
 };
 return {store,sent,grants};
}
async function instance(n,redis,f,starts) {
 const {createArtistDiscoveryResolver}=await import(`../../api/utils/artist-discovery.js?instance=${n}`);
 return createArtistDiscoveryResolver({redis,appleCatalog:null,budgetMs:10000,getFn:async()=>null,setFn:async()=>{},
  fetchFn:(url,options)=>{if(new URL(url).hostname==='musicbrainz.org')starts.push(Date.now());return f.fetchFn(url,options);}});
}

test('two instances share one MusicBrainz lease: grants stay 1.05 s apart, waiters sleep out the lease, and a never-expiring old gate key cannot shut it',async t=>{
 const {MUSICBRAINZ_LEASE_KEY,MUSICBRAINZ_SPACING_MS}=await import('../../api/utils/artist-discovery.js?instance=0');
 // Production's state before this fix: the old gate key, held without expiry.
 const redis=memoryRedis(t,[[OLD_GATE,{value:'1',expiresAt:Infinity}]]),wrapper=createRedisFromEnv(env);
 const f=discoveryFixture(),starts=[];
 const [a,b]=await Promise.all([1,2].map(n=>instance(n,wrapper,f,starts)));
 const [planA,planB]=await Promise.all([a(target),b(target)]);
 assert.ok(planA&&planB,'both instances discover the artist');
 const grants=redis.grants.filter(g=>g.key===MUSICBRAINZ_LEASE_KEY).map(g=>g.at);
 assert.equal(starts.length,4);assert.equal(grants.length,starts.length,'one lease per MusicBrainz request');
 const gaps=grants.slice(1).map((at,i)=>at-grants[i]);
 assert.ok(gaps.every(gap=>gap>=MUSICBRAINZ_SPACING_MS),`lease grant gaps ${gaps.join(', ')} ms`);
 const sets=redis.sent.filter(c=>c[0]==='set');
 assert.ok(sets.every(c=>c.join()===['set',MUSICBRAINZ_LEASE_KEY,'1','nx','px',MUSICBRAINZ_SPACING_MS].join()),JSON.stringify(sets[0]));
 // A refused lease waits out the holder's PTTL instead of polling.
 assert.ok(redis.sent.length<=16,`${redis.sent.length} lease commands for 4 requests`);
 assert.equal(redis.store.get(OLD_GATE).expiresAt,Infinity);
 assert.ok(!redis.sent.some(c=>c[1]===OLD_GATE));
});

test('a lease still held for a moment is retried after the holder\'s remaining milliseconds, read from PTTL, not after a whole lease',async()=>{
 const {createArtistDiscoveryResolver}=await import('../../api/utils/artist-discovery.js?instance=3');
 // This process's previous lease outlives its own spacing by a Redis trip.
 const attempts=[];let reads=0;const redis={set:async()=>{attempts.push(Date.now());return attempts.length===1?null:'OK';},pttl:async()=>{reads++;return 5;}};
 const f=discoveryFixture(),resolve=createArtistDiscoveryResolver({fetchFn:f.fetchFn,redis,getFn:async()=>null,setFn:async()=>{},appleCatalog:null,budgetMs:10000});
 assert.ok(await resolve(target));
 assert.ok(attempts[1]-attempts[0]<100,`retried after ${attempts[1]-attempts[0]} ms`);assert.equal(reads,1,'the wait comes from the holder\'s PTTL');
});

test('a failing lease command suspends the cache like any cache command, and a suspended or never-expiring lease abstains at once',async t=>{
 const {createArtistDiscoveryResolver}=await import('../../api/utils/artist-discovery.js?instance=4');
 t.mock.method(console,'warn',()=>{});
 let sets=0;const failing={set:async()=>{sets++;throw new TypeError('res.map is not a function');},pttl:async()=>-2};
 const f=discoveryFixture(),options={fetchFn:f.fetchFn,getFn:async()=>null,setFn:async()=>assert.fail('no absence cache after a failed gate'),appleCatalog:null,budgetMs:10000};
 assert.equal(await createArtistDiscoveryResolver({...options,redis:failing})(target),null);
 assert.ok(cacheUnavailable(failing));assert.equal(f.calls.length,0);
 // With the cache suspended, the next lookup neither waits for nor takes this process's MusicBrainz slot.
 let started=Date.now();
 assert.equal(await createArtistDiscoveryResolver({...options,redis:failing})(target),null);
 assert.equal(sets,1,'a suspended cache is not asked again');assert.ok(Date.now()-started<500,`abstained after ${Date.now()-started} ms`);
 const stuck={set:async()=>null,pttl:async()=>-1};started=Date.now();
 assert.equal(await createArtistDiscoveryResolver({...options,redis:stuck})(target),null);
 assert.ok(Date.now()-started<2500,'no wait for the budget');assert.ok(!cacheUnavailable(stuck));assert.equal(f.calls.length,0);
});
