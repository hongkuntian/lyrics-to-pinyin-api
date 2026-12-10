// node:crypto for backend modules in recorded and replayed runs.
// Production pins some lyric content by SHA-256 (reviewed sources, rejected
// sheets, timing corrections). A cassette's lyric text is redacted, so those
// digests differ on replay. Recording logs each digest with its call site and
// a letter-blind skeleton of its input; pairing a live digest with the replay
// digest of the same skeleton gives a redacted->original map that the cassette
// stores and replay applies. Without an active run this module is node:crypto.
import * as crypto from 'node:crypto';
export * from 'node:crypto';

const STATE=Symbol.for('lyrica.contentDigests');
const here=new URL(import.meta.url).pathname;
function callSite() {
 for(const line of (new Error().stack??'').split('\n').slice(1)) {
  const match=/(?:file:\/\/)?(\/[^\s)]+?):(\d+):\d+\)?$/.exec(line.trim());
  if(!match||match[1]===here)continue;
  const at=match[1].lastIndexOf('/api/');
  return at>=0?`${match[1].slice(at+1)}:${match[2]}`:null;
 }
 return null;
}
// Letters vary under redaction; everything else (timing, punctuation, layout) does not.
const skeleton=text=>crypto.createHash('sha256').update(text.replace(/\p{L}|\p{M}/gu,'·')).digest('hex').slice(0,24);

export function createHash(algorithm,...rest) {
 const hash=crypto.createHash(algorithm,...rest),state=globalThis[STATE];
 if(!state||String(algorithm).toLowerCase()!=='sha256')return hash;
 const parts=[],update=hash.update.bind(hash),digest=hash.digest.bind(hash);
 hash.update=(data,encoding)=>{parts.push(typeof data==='string'?data:Buffer.from(data.buffer??data,data.byteOffset,data.byteLength).toString('utf8'));update(data,encoding);return hash;};
 hash.digest=encoding=>{
  const value=digest(encoding);
  if(encoding!=='hex')return value;
  const input=parts.join(''),site=callSite();
  if(site&&/\p{L}/u.test(input))state.log.push({site,length:input.length,skeleton:skeleton(input),digest:value});
  return state.map?.[value]??value;
 };
 return hash;
}

export default {...crypto,createHash};

// Called by a worker before the run: log digests, and on replay apply the map.
export function trackContentDigests(map=null) {
 globalThis[STATE]={log:[],map};
 return globalThis[STATE];
}

// Pair live and replay digests computed at the same call site over inputs
// that differ only in letters. Returns new pairs (replay digest -> live digest).
export function pairDigests(live,replay,known={}) {
 const shape=entry=>`${entry.site}|${entry.length}|${entry.skeleton}`;
 const originals=new Map(),redacted=new Map();
 for(const entry of live)(originals.get(shape(entry))??originals.set(shape(entry),new Set()).get(shape(entry))).add(entry.digest);
 for(const entry of replay)(redacted.get(shape(entry))??redacted.set(shape(entry),new Set()).get(shape(entry))).add(entry.digest);
 const pairs={};
 // A shape seen with more than one input on either side is ambiguous: no pair.
 for(const [key,values] of redacted) {
  const original=originals.get(key);
  if(values.size!==1||original?.size!==1)continue;
  const [from]=values,[to]=original;
  if(from!==to&&known[from]===undefined)pairs[from]=to;
 }
 return pairs;
}
