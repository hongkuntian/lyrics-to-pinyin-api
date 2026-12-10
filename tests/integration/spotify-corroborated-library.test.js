import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {libraryDB} from '../helpers/library-db.js';
import {harness,recording,starts,times,wordsOf} from '../helpers/spotify-corroboration.js';
import {streamResponse,frames} from '../helpers/stream-http.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {lyricRequestKey,requestKey} from '../../api/utils/song-library/document.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';
import {LYRIC_SELECTION_REVISION as revision} from '../../api/utils/lyric-annotations.js';

const ordinary=requestKey(recording),capable=lyricRequestKey(recording,3);
const lookup=(store,key)=>store.documentForRequest(key,revision);
const agePointer=(db,key,age)=>db.query("UPDATE lyric_requests SET checked_at=now()-($2::integer * interval '1 minute') WHERE request_key=$1 AND selection_revision=$3",[key,age,revision]);
const verified=doc=>doc.response.metadata.corroboration_verified_at_ms;

// Each acquisition can run on a different raw worker. This exercises the DB
// fallback even when that worker has no memory/Redis copy of the old supplement.
function library(store,{sharedRaw}={}) {
 const control={mode:'supplement',unavailable:false,acquisitions:[]};
 const load=lyricLoader(async(req,res)=>{
   assert.deepEqual(req.body.recording,recording);
   const {lyric_sources_version:version,refresh=false}=req.body.options;
   control.acquisitions.push({version,refresh});
   if(control.unavailable)return res.status(503).json({code:'provider_unavailable'});
   const raw=sharedRaw??harness();raw.state.mode=control.mode;
   const result=await raw.call(version,refresh);
   return res.status(result.statusCode).json(result.body);
 });
 const service=createSongLibraryService({store,loadLyrics:load,logger:{error(){}}});
 async function call(version,options={}) {
   const res=streamResponse();
   await service({method:'POST',lyricaUser:{id:'reader-a'},body:{action:'lyrics',recording,
     ...(version===undefined?{}:{lyric_sources_version:version}),...options}},res);
   return res;
 }
 return {control,call};
}
function ready(res) {
 assert.equal(res.statusCode,200);assert.equal(res.body?.state,'ready',JSON.stringify(res.body));
 return res.body.document;
}
function compareEditions(plain,supplement) {
 assert.notEqual(plain.id,supplement.id);assert.notEqual(plain.timingRevision,supplement.timingRevision);
 assert.equal(plain.textRevision,supplement.textRevision);assert.equal(plain.readingRevision,supplement.readingRevision);
 assert.equal(supplement.recordingBinding.requestHash,ordinary);assert.equal(supplement.recordingBinding.source.itemID,'101');
 assert.equal(supplement.response.metadata.lyric_timing.source,'netease:202:yrc');
 assert.deepEqual(times(plain.response),starts);assert.equal(wordsOf(plain.response).length,0);
 assert.deepEqual(times(supplement.response),starts.map(start=>start-200));assert.equal(wordsOf(supplement.response).length,starts.length);
}

test('v2 → v3 → v2 uses the normal lookup lease and reopens independently bound request pointers',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'corroborated-library-'));
 let {db,store}=await libraryDB(directory);
 t.after(async()=>{await db.close();await rm(directory,{recursive:true,force:true});});
 let api=library(store);
 const plain=ready(await api.call());
 assert.equal(ready(await api.call(3)).id,plain.id,'a recent readable ordinary primary keeps its five-minute lifetime');
 assert.equal(api.control.acquisitions.length,1);
 await agePointer(db,ordinary,6);
 const lease=await store.claimLookup(capable,revision);
 try {
   const busy=await api.call(3);assert.equal(busy.statusCode,202);assert.equal(busy.body.state,'loading_lyrics');
   assert.equal(ready(await api.call(2,{refresh:true})).id,plain.id,'the ordinary lease is independent');
 }finally{await store.releaseLookup(capable,revision,lease);}
 await agePointer(db,ordinary,6);
 const supplemental=ready(await api.call(3));
 compareEditions(plain,supplemental);assert.deepEqual(api.control.acquisitions.at(-1),{version:3,refresh:true});
 assert.equal((await lookup(store,ordinary)).id,plain.id);assert.equal((await lookup(store,capable)).id,supplemental.id);
 const observedAt=verified(supplemental);
 await db.close();({db,store}=await libraryDB(directory));api=library(store);
 const saved=await lookup(store,capable);assert.equal(saved.requestKey,ordinary);
 assert.equal(saved.requestEvidence.requestHash,ordinary);assert.equal(saved.requestEvidence.corroborationVerifiedAtMS,observedAt);
 assert.equal(saved.sourceCapsule.lyricTiming.corroboration.timelineRevision,supplemental.response.metadata.lyric_timing.corroboration.timelineRevision);
 assert.deepEqual(publicDocument(saved,recording).recordingBinding,supplemental.recordingBinding);
 const stream=await api.call(3,{delivery:'progressive-v1'});
 const events=frames(stream);assert.deepEqual(events.map(e=>e.event),['readable','complete']);
 assert.equal(events[0].response.metadata.lyric_timing.source,'netease:202:yrc');assert.equal(events[1].document.id,supplemental.id);
 assert.equal(ready(await api.call(2)).id,plain.id);
 assert.equal((await db.query('SELECT count(*) AS n FROM lyric_lookups WHERE selection_revision=$1',[revision])).rows[0].n,0);
});

test('transient DB refresh preserves the exact accepted edition, source age and original checked time',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store);
 const initial=ready(await call(3));const observedAt=verified(initial);assert.ok(observedAt);
 await agePointer(db,capable,1500);
 const previous=await lookup(store,capable);
 control.unavailable=true;
 const fallback=await call(3);
 assert.equal(ready(fallback).id,initial.id);assert.equal(fallback.body.refreshError,'provider_unavailable');
 assert.equal(verified(fallback.body.document),observedAt);
 assert.equal((await call(3,{refresh:true})).statusCode,503);
 control.unavailable=false;control.mode='inconclusive';
 const retained=ready(await call(3,{refresh:true}));
 assert.equal(retained.id,initial.id);assert.equal(retained.timingRevision,initial.timingRevision);assert.equal(verified(retained),observedAt);
 const after=await lookup(store,capable);
 assert.equal(new Date(after.checkedAt).getTime(),new Date(previous.checkedAt).getTime());
 assert.equal(after.requestEvidence.corroborationVerifiedAtMS,observedAt);
});

test('expired evidence and a mismatched donor stripped of its proof never reach progressive readers or stale error fallback',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store);
 for(const corrupt of ['expired','stripped']){
   control.mode='supplement';control.unavailable=false;
   const previous=ready(await call(3,{refresh:true}));
   if(corrupt==='expired') {
     const expired=Date.now()-86_401_000;
     await db.query("UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{corroborationVerifiedAtMS}',to_jsonb($2::bigint)), checked_at=now() WHERE request_key=$1",[capable,expired]);
   }else{
     await db.query("UPDATE lyric_documents SET response=(response #- '{metadata,lyric_timing,corroboration}') #- '{metadata,corroboration_verified_at_ms}' WHERE id=$1",[previous.id]);
   }
   control.unavailable=true;
   for(const options of [{},{delivery:'progressive-v1'}]) {
     const denied=await call(3,options);
     assert.equal(denied.statusCode,503,corrupt);assert.equal(denied.body.code,'provider_unavailable');
     assert.equal(denied.body.document,undefined);assert.deepEqual(frames(denied),[],corrupt);
   }
   control.unavailable=false;control.mode='decisive';
   const recovery=ready(await call(3));
   assert.notEqual(recovery.id,previous.id);assert.deepEqual(times(recovery.response),starts);
   assert.equal(recovery.response.metadata.lyric_timing,undefined);assert.equal((await lookup(store,capable)).id,recovery.id);
 }
});

test('conclusive rejection and changed line anchors retire the supplement without changing the ordinary pointer',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store);
 const plain=ready(await call(2));
 for(const mode of ['decisive','changed']){
   control.mode='supplement';
   const previous=ready(await call(3,{refresh:true}));compareEditions(plain,previous);
   control.mode=mode;
   const replacement=ready(await call(3,{refresh:true}));
   assert.equal(replacement.response.metadata.lyric_timing,undefined);assert.equal(wordsOf(replacement.response).length,0);
   assert.equal(times(replacement.response)[0],starts[0]+(mode==='changed'?100:0));
   assert.equal((await lookup(store,capable)).id,replacement.id);assert.equal((await lookup(store,ordinary)).id,plain.id);
   assert.equal((await store.document(previous.id)).timingRevision,previous.timingRevision);
 }
});

test('a warm raw worker returning the retained proof cannot renew the durable pointer age',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store,{sharedRaw:harness()});
 const initial=ready(await call(3));
 await agePointer(db,capable,60);
 const before=await lookup(store,capable);
 control.mode='inconclusive';
 const retained=ready(await call(3,{refresh:true}));
 assert.equal(retained.id,initial.id);assert.equal(verified(retained),verified(initial));
 const after=await lookup(store,capable);
 assert.equal(after.requestEvidence.corroborationVerifiedAtMS,before.requestEvidence.corroborationVerifiedAtMS);
 assert.equal(new Date(after.checkedAt).getTime(),new Date(before.checkedAt).getTime());
});

test('a fresh exact source can restore a damaged immutable payload at the same content ID',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {call}=library(store);
 const before=ready(await call(3));
 await db.query("UPDATE lyric_documents SET response=response #- '{metadata,lyric_timing,corroboration}' WHERE id=$1",[before.id]);
 const repaired=ready(await call(3));
 assert.equal(repaired.id,before.id);
 assert.deepEqual(repaired.response.metadata.lyric_timing,before.response.metadata.lyric_timing);
 assert.equal(publicDocument(await lookup(store,capable),recording).id,before.id);
});

test('an expired supplement can fall back to the independently admitted plain head during an outage',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store);
 const plain=ready(await call(2));
 const supplement=ready(await call(3,{refresh:true}));compareEditions(plain,supplement);
 await db.query("UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{corroborationVerifiedAtMS}',to_jsonb($2::bigint)) WHERE request_key=$1",[capable,Date.now()-86_401_000]);
 control.unavailable=true;
 const response=await call(3);
 assert.equal(ready(response).id,plain.id);
 assert.equal(response.body.refreshError,'provider_unavailable');
 assert.deepEqual(times(response.body.document.response),starts);
 assert.equal(response.body.document.response.metadata.corroboration_check,undefined);
});

test('the first capable lookup repairs an identical damaged plain document reached by the legacy pointer',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {call,control}=library(store);
 const plain=ready(await call(2));control.mode='decisive';
 await db.query("UPDATE lyric_documents SET response=jsonb_set(response,'{lines,0,original}',to_jsonb('damaged'::text)) WHERE id=$1",[plain.id]);
 assert.equal(await lookup(store,capable),null);
 const repaired=ready(await call(3));
 assert.equal(repaired.id,plain.id);assert.equal(repaired.response.lines[0].original,plain.response.lines[0].original);
 assert.equal(publicDocument(await lookup(store,ordinary),recording).id,repaired.id);
});

test('a refresh that reuses its proof still withdraws a dialect estimate from the pointer, without renewing its age',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {control,call}=library(store,{sharedRaw:harness()});
 const initial=ready(await call(3));
 await agePointer(db,capable,60);
 // A pointer carrying an estimate from an earlier acquisition. A NetEase
 // primary never emits one, so this refresh's acquisition has none.
 const earlier={version:'provider-dialect-1',source:{provider:'qq',id:'1829615'},language:'yue',label:'粤语',evidence_sha256:'1'.repeat(64),text_sha256:'2'.repeat(64)};
 await db.query(`UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{providerDialect}',$2::jsonb) WHERE request_key=$1 AND selection_revision=$3`,
  [capable,JSON.stringify(earlier),revision]);
 const before=await lookup(store,capable);
 assert.deepEqual(before.requestEvidence.providerDialect,earlier);
 control.mode='inconclusive';
 const retained=ready(await call(3,{refresh:true}));
 assert.equal(retained.id,initial.id);assert.equal(verified(retained),verified(initial));
 const after=await lookup(store,capable);
 assert.equal(after.requestEvidence.providerDialect,undefined);
 assert.equal(after.requestEvidence.corroborationVerifiedAtMS,before.requestEvidence.corroborationVerifiedAtMS);
 assert.equal(new Date(after.checkedAt).getTime(),new Date(before.checkedAt).getTime());
});
