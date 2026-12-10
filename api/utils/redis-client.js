import {Redis} from '@upstash/redis';

// Stable wrapper for the circuit breaker, fresh abort signal for each command.
// Every command forwards all of its arguments: a SET's options (NX, PX) are the
// caller's lease semantics, and dropping them made a lease an unconditional,
// never-expiring write.
export const REDIS_COMMANDS=Object.freeze(['get','set','setex','eval']);
export function createRedisFromEnv(env=process.env, Client=Redis) {
  const url=env.LYRICA_CACHE_KV_REST_API_URL;
  const token=env.LYRICA_CACHE_KV_REST_API_TOKEN;
  if(!url || !token) return null;
  const client=()=>new Client({url,token,retry:false,signal:AbortSignal.timeout(300)});
  return Object.fromEntries(REDIS_COMMANDS.map(name=>[name,(...args)=>client()[name](...args)]));
}
