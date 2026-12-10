import test from 'node:test';
import assert from 'node:assert/strict';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';
test('all cache commands use replacement credentials and fresh bounded signals',async()=>{
 const seen=[];
 class Client {
   constructor(options){seen.push(options);}
   get(){return 1;}set(){return 'OK';}setex(){return 'OK';}
   eval(script,keys,args){assert.equal(script,'return ARGV[1]');assert.deepEqual(keys,['a']);return args[0];}
 }
 const redis=createRedisFromEnv({LYRICA_CACHE_KV_REST_API_URL:'https://replacement.test',LYRICA_CACHE_KV_REST_API_TOKEN:'fixture-new',LYRICS_KV_REST_API_URL:'https://old.test',LYRICS_KV_REST_API_TOKEN:'fixture-old'},Client);
 assert.equal(await redis.get('a'),1);await redis.set('a',2);await redis.setex('a',60,2);
 assert.equal(await redis.eval('return ARGV[1]',['a'],[7]),7);
 assert.equal(seen.length,4);assert.ok(seen.every(x=>x.url==='https://replacement.test' && x.token==='fixture-new' && x.retry===false));
 assert.equal(new Set(seen.map(x=>x.signal)).size,4);
 assert.equal(createRedisFromEnv({}),null);
});

// The prerelease cutover intentionally drops unbranded Redis aliases.
test('cache configuration requires the complete canonical pair and never mixes aliases',()=>{
 class Client { constructor(){assert.fail('unconfigured client');} }
 const aliases={LYRICS_KV_REST_API_URL:'https://retired.test',LYRICS_KV_REST_API_TOKEN:'retired'};
 assert.equal(createRedisFromEnv(aliases,Client),null);
 assert.equal(createRedisFromEnv({...aliases,LYRICA_CACHE_KV_REST_API_URL:'https://current.test'},Client),null);
 assert.equal(createRedisFromEnv({...aliases,LYRICA_CACHE_KV_REST_API_TOKEN:'current'},Client),null);
});

// Upstash's REST client, as production constructs it, with the network replaced:
// the commands it would send to Redis.
function upstashWire(t) {
 const sent=[],fetch=globalThis.fetch;t.after(()=>{globalThis.fetch=fetch;});
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body),pipeline=new URL(url).pathname.endsWith('/pipeline');
  sent.push(...(pipeline?body:[body]));
  const answer=command=>({result:command[0]==='get'?null:command[0]==='eval'?1:command[0]==='pttl'?-2:'OK'});
  return new Response(JSON.stringify(pipeline?body.map(answer):answer(body)),{status:200});
 };
 return sent;
}
const env={LYRICA_CACHE_KV_REST_API_URL:'https://kv.unit',LYRICA_CACHE_KV_REST_API_TOKEN:'fixture'};

test('every command reaches Redis with all of its arguments, SET options included',async t=>{
 const sent=upstashWire(t),redis=createRedisFromEnv(env);
 assert.equal(await redis.set('lease','1',{nx:true,px:1050}),'OK');
 assert.equal(await redis.set('plain','v'),'OK');
 assert.equal(await redis.setex('k',60,'v'),'OK');
 assert.equal(await redis.get('k'),null);
 assert.equal(await redis.eval('return 1',['k'],['a']),1);
 assert.equal(await redis.pttl('lease'),-2);
 assert.deepEqual(sent,[['set','lease','1','nx','px',1050],['set','plain','v'],['setex','k',60,'v'],['get','k'],['eval','return 1',1,'k','a'],['pttl','lease']]);
});

test('a forwarding wrapper of the client\'s own methods: no command takes a fixed argument list',async()=>{
 const calls=[];
 class Client { constructor(){} }
 for(const name of ['get','set','setex','eval','pttl'])Client.prototype[name]=function(...args){calls.push([name,...args]);return name;};
 const redis=createRedisFromEnv(env,Client),extra={marker:true};
 for(const name of Object.keys(redis))assert.equal(await redis[name]('a','b','c',extra),name);
 assert.deepEqual(calls.map(c=>c.length),Object.keys(redis).map(()=>5));
 assert.ok(calls.every(c=>c[4]===extra));
});
