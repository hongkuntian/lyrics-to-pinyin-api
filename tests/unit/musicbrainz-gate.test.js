// The MusicBrainz rate gate through production's Redis wrapper and Upstash's own
// client, over an in-memory Redis that keeps NX and PX. Two imports of the
// discovery module stand for two serverless instances: each has its own process
// gate and both share the Redis lease.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {recording,discoveryFixture} from '../helpers/artist-discovery.js';

const target=spotifySearchRequest(recording);
const env={LYRICA_CACHE_KV_REST_API_URL:'https://kv.unit',LYRICA_CACHE_KV_REST_API_TOKEN:'fixture'};
const OLD_GATE='lyrics:musicbrainz:request-gate';

function memoryRedis(t,entries=[]) {
 const store=new Map(entries),sent=[],fetch=globalThis.fetch;t.after(()=>{globalThis.fetch=fetch;});
 const live=key=>{const e=store.get(key);if(e&&e.expiresAt<=Date.now())store.delete(key);return store.get(key);};
 const run=([name,key,value,...options])=>{
  sent.push([name,key,value,...options]);
  if(name!=='set')throw new Error('unexpected command '+name);
  const nx=options.includes('nx'),px=options.indexOf('px');
  if(nx&&live(key))return null;
  store.set(key,{value,expiresAt:px<0?Infinity:Date.now()+Number(options[px+1])});
  return 'OK';
 };
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body),pipeline=new URL(url).pathname.endsWith('/pipeline');
  const answer=command=>({result:run(command)});
  return new Response(JSON.stringify(pipeline?body.map(answer):answer(body)),{status:200});
 };
 return {store,sent,live};
}
async function instance(n,redis,f,starts) {
 const {createArtistDiscoveryResolver}=await import(`../../api/utils/artist-discovery.js?instance=${n}`);
 return createArtistDiscoveryResolver({redis,appleCatalog:null,budgetMs:10000,getFn:async()=>null,setFn:async()=>{},
  fetchFn:(url,options)=>{if(new URL(url).hostname==='musicbrainz.org')starts.push(Date.now());return f.fetchFn(url,options);}});
}

test('two instances share one MusicBrainz lease: requests stay 1.05 s apart, and a never-expiring old gate key cannot shut it',async t=>{
 const {MUSICBRAINZ_LEASE_KEY,MUSICBRAINZ_SPACING_MS}=await import('../../api/utils/artist-discovery.js?instance=0');
 // Production's state before this fix: the old gate key, held without expiry.
 const redis=memoryRedis(t,[[OLD_GATE,{value:'1',expiresAt:Infinity}]]),wrapper=createRedisFromEnv(env);
 const f=discoveryFixture(),starts=[];
 const [a,b]=await Promise.all([1,2].map(n=>instance(n,wrapper,f,starts)));
 const [planA,planB]=await Promise.all([a(target),b(target)]);
 assert.ok(planA&&planB,'both instances discover the artist');
 assert.equal(starts.length,4);
 const gaps=starts.slice(1).map((at,i)=>at-starts[i]);
 assert.ok(gaps.every(gap=>gap>=MUSICBRAINZ_SPACING_MS-20),`MusicBrainz request gaps ${gaps.join(', ')} ms`);
 const leases=redis.sent.filter(c=>c[1]===MUSICBRAINZ_LEASE_KEY);
 assert.ok(leases.length>=4);
 assert.ok(leases.every(c=>c.join()===['set',MUSICBRAINZ_LEASE_KEY,'1','nx','px',MUSICBRAINZ_SPACING_MS].join()),JSON.stringify(leases[0]));
 assert.ok(redis.store.get(MUSICBRAINZ_LEASE_KEY).expiresAt<=Date.now()+MUSICBRAINZ_SPACING_MS,'the lease expires');
 assert.equal(redis.store.get(OLD_GATE).expiresAt,Infinity);
 assert.ok(!redis.sent.some(c=>c[1]===OLD_GATE));
});

test('a lease still held for a moment is retried after a short poll, not a whole lease',async()=>{
 const {createArtistDiscoveryResolver}=await import('../../api/utils/artist-discovery.js?instance=3');
 // This process's previous lease outlives its own spacing by a Redis trip.
 const attempts=[];const redis={set:async()=>{attempts.push(Date.now());return attempts.length===1?null:'OK';}};
 const f=discoveryFixture(),resolve=createArtistDiscoveryResolver({fetchFn:f.fetchFn,redis,getFn:async()=>null,setFn:async()=>{},appleCatalog:null,budgetMs:10000});
 assert.ok(await resolve(target));
 assert.ok(attempts[1]-attempts[0]<300,`retried after ${attempts[1]-attempts[0]} ms`);
});
