import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateSchema} from './schema-validator.js';
import {bundle} from '../helpers/prepared-edition.js';
import {preparedRequest} from '../../api/utils/prepared-editions/service.js';
import {reviewed} from '../../api/utils/prepared-editions/onboarding-pins.js';
import {POOL} from '../../api/utils/prepared-editions/core.js';
import {spotifyRequestHash} from '../../api/utils/song-library/spotify-recording.js';

const json=path=>JSON.parse(readFileSync(new URL('../../'+path,import.meta.url)));
const {entries}=json('curation/starter-spotify/recordings.json');
const schema=json('contracts/prepared-edition-request.schema.json'),reply=json('contracts/prepared-edition-response.schema.json');
const recording=track=>({version:3,provider:'spotify',item_id:track.id,metadata:{origin:'spotify',observation:'app_remote',
 artists_complete:false,title:track.title,artists:[track.artists[0]],album:track.release,duration_ms:track.durationMs}});
const song=POOL.cmn.find(s=>s.id==='cmn-1019650261');
const spotify=json('docs/research/reported-song-corpus.json').cases.find(c=>c.caseID==='spotify-hebe-little-happiness-app-remote-265522-artist').request.recording;
const base={spotify,use:'play'};
const fixture=()=>{
 const b=bundle({song,duration:265.522});
 b.rights.policy='onboarding-46';
 const row={bundle:b,state:'published',generation:'1'};
 return {row,b,store:{lookup:async()=>row,edition:async()=>row}};
};

test('only reviewed Spotify IDs and clocks map to their exact published sample',async()=>{
 for(const entry of entries){
  const track=entry.spotify??entry.candidate;
  const lookup=async input=>preparedRequest({action:'prepared_lookup',use:'read',spotify:input},{store:{lookup:async variant=>{
   assert.equal(entry.status,'verified');
   assert.deepEqual(variant,{provider:'apple',catalogID:entry.apple[0].id,storefront:'ca'});
   return null;
  }}});
  if(entry.status==='held')await assert.rejects(lookup(recording(track)),{code:'variant_unavailable'});
  else assert.deepEqual(await lookup(recording(track)),{state:'unprepared'});
 }
 const {store}=fixture();
 for(const input of [{...base,variant:song.recordings[0]},{...base,spotify:{...spotify,requested_item_id:'A'.repeat(22)}},
  {...base,spotify:{...spotify,metadata:{...spotify.metadata,duration_ms:260000}}}]){
  await assert.rejects(preparedRequest({action:'prepared_lookup',...input},{store}));
 }
});

test('a Spotify sample opens with the compact listing bound to the same request and artifact IDs',async()=>{
 const {buildArtifactIndex,actionKey}=await import('../../api/utils/prepared-editions/artifact-index.js');
 const {descriptors}=await import('../../api/utils/prepared-editions/core.js');
 const {row,b}=fixture(),artifactIndex=buildArtifactIndex(b,descriptors(b)),compact={...row,artifactIndex};
 const store={lookup:async(_,o)=>o?.index?compact:row,editionListing:async()=>compact,edition:async()=>row};
 for(const input of [{action:'prepared_lookup',...base},{action:'prepared_grant',...base,editionID:b.editionID,generation:'1'}]){
  const full=await preparedRequest(input,{store}),lean=await preparedRequest({...input,artifactIndex:'action-sha256-1'},{store});
  assert.deepEqual(validateSchema(reply,{version:1,...lean}),[]);
  assert.equal(lean.grant.spotifyRequestHash,spotifyRequestHash(spotify));
  assert.deepEqual({...lean.grant,expiresAt:null},{...full.grant,expiresAt:null});
  const raw=Buffer.from(lean.artifactIndex.entries,'base64'),ids=new Map();
  for(let i=0;i<lean.artifactIndex.count;i++)ids.set(raw.toString('hex',i*64,i*64+32),raw.toString('hex',i*64+32,i*64+64));
  for(const a of full.artifacts)assert.equal(ids.get(actionKey(a)),a.id);
 }
 await assert.rejects(preparedRequest({action:'prepared_lookup',...base,artifactIndex:'action-sha256-1',spotify:{...spotify,metadata:{...spotify.metadata,duration_ms:260000}}},{store}));
});

test('grants and free help stay bound through refresh, alias mismatch and withdrawal',async()=>{
 const {row,b,store}=fixture();
 const send=async input=>{
  assert.deepEqual(validateSchema(schema,input),[]);
  const result=await preparedRequest(input,{store});
  assert.deepEqual(validateSchema(reply,{version:1,...result}),[]);
  assert.equal(result.grant.spotifyRequestHash,spotifyRequestHash(spotify));
  return result;
 };
 const lookup=await send({action:'prepared_lookup',...base});
 assert.equal(lookup.edition.songID,song.id);
 const grant={...base,editionID:b.editionID,generation:'1',action:'prepared_grant'};
 await send(grant);
 for(const kind of ['translation','batch']){
  const artifact=b.artifacts.find(a=>a.kind===kind);
  assert.deepEqual((await send({...grant,action:'prepared_artifact',artifactID:artifact.id})).artifact,artifact);
 }
 const wrong=recording(entries.find(e=>e.spotify&&e.starterId!==song.id).spotify);
 await assert.rejects(preparedRequest({...grant,spotify:wrong},{store}),{code:'variant_unavailable'});
 row.generation='2';
 await assert.rejects(preparedRequest(grant,{store}),{code:'publication_changed'});
 row.state='withdrawn';
 await assert.rejects(preparedRequest(grant,{store}),{code:'prepared_unavailable'});
});

test('a prepared QRC gets the reviewed Spotify timing once without changing the publication',async()=>{
 const {b,store}=fixture(),doc=b.artifacts.find(a=>a.kind==='document'),r=doc.content.response;
 doc.id=reviewed[song.id][0];
 r.song.id='104838718';
 r.metadata.catalog_resolution={requested:{catalog_id:'1019650261'}};
 r.metadata.recording_match={catalog_id:'1019650261'};
 r.song_details={catalog_id:'1019650261',credits:[]};
 Object.assign(r.metadata.lyric_timing,{source:'qq:104838718:qrc',revision:'be8946e2ca5c90d9cf6320d9123c29170d3f8d755e3d603a8c104b6c9c65a541'});
 r.lines[0].timestamp=12.787;
 Object.assign(r.lines[0].vocalTiming.segments[0],{start:12.787,end:13.089});
 r.lines[0].vocalTiming.end=17.297;
 const original=structuredClone(doc);
 const input={...base,action:'prepared_artifact',editionID:b.editionID,generation:'1',artifactID:doc.id};
 for(const duration_ms of [265521,265522]){
  const observed={...spotify,metadata:{...spotify.metadata,duration_ms}};
  const result=await preparedRequest({...input,spotify:observed},{store});
  assert.deepEqual(validateSchema(reply,{version:1,...result}),[]);
  const {response,recordingBinding:binding}=result.artifact.spotifyDocument;
  assert.equal(binding.requestHash,spotifyRequestHash(observed));
  assert.equal(binding.synchronizationEligible,true);
  assert.equal(response.metadata.lyric_timing.recordingID,spotify.item_id);
  assert.equal(response.metadata.lyric_timing.provider,'spotify');
  assert.equal(response.metadata.timing_correction.offset_ms,2800);
  assert.equal(response.lines[0].timestamp,15.587);
  assert.equal(response.lines[0].vocalTiming.segments[0].end,15.889);
  assert.equal(response.metadata.catalog_resolution??response.metadata.recording_match??response.song_details?.catalog_id,undefined);
  assert.deepEqual(doc,original);
 }
 r.metadata.lyric_timing.revision='c'.repeat(64);
 await assert.rejects(preparedRequest(input,{store}),{code:'variant_unavailable'});
});

test('喜歡妳 shortens only the trailing hold and rejects an overrun or unreviewed document',async()=>{
 const track=entries.find(e=>e.starterId==='yue-1443314381').spotify;
 const target=POOL.yue.find(s=>s.id==='yue-1443314381');
 const b=bundle({song:target,duration:275.82}),row={bundle:b,state:'published',generation:'1'};
 b.rights.policy='onboarding-46';
 const doc=b.artifacts.find(a=>a.kind==='document'),line=doc.content.response.lines[0];
 line.vocalTiming.end=275.82;
 line.vocalTiming.segments[0].end=273.73;
 const read=()=>preparedRequest({action:'prepared_artifact',use:'read',spotify:recording(track),editionID:b.editionID,
  generation:'1',artifactID:doc.id},{store:{lookup:async()=>row,edition:async()=>row}});
 await assert.rejects(read(),{code:'variant_unavailable'});
 doc.id=reviewed[target.id][0];
 const result=await read(),delivered=result.artifact.spotifyDocument.response.lines[0];
 assert.equal(delivered.vocalTiming.end,273.893);
 assert.deepEqual(delivered.vocalTiming.segments,line.vocalTiming.segments);
 assert.equal(line.vocalTiming.end,275.82);
 line.vocalTiming.segments[0].end=273.9;
 await assert.rejects(read(),{code:'variant_unavailable'});
});
