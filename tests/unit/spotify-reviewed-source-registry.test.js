import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {reviewedSpotifySourceID,reviewedDurationAllowance} from '../../api/utils/spotify-reviewed-source.js';
const registry=createRequire(import.meta.url)('../../api/data/spotify-reviewed-sources.json');
const recordings=registry.recordings.flatMap(entry=>[entry.request.metadata,...(entry.additionalMetadata??[])]
 .map(metadata=>({...entry,request:{...entry.request,metadata}})));
const requestFor=({item_id,metadata:m})=>({recordingProvider:'spotify',recordingItemID:item_id,title:m.title,album:m.album,isrc:m.isrc,explicit:m.explicit,duration:m.duration_ms/1000,
 artist:m.artists.join(' & '),creditedArtistNames:[...m.artists],creditedArtistsComplete:m.artists_complete!==false,...(m.artist_ids?{creditedArtistIDs:[...m.artist_ids]}:{})});
test('every reviewed entry is reached by its own request at its own provider, and only there',()=>{
 for(const entry of recordings) {
  const request=requestFor(entry.request);
  assert.equal(reviewedSpotifySourceID(request,entry.source.provider),entry.source.id,entry.id);
  for(const provider of ['netease','qq'].filter(p=>p!==entry.source.provider))
   assert.equal(reviewedSpotifySourceID(request,provider),null,`${entry.id} at ${provider}`);
 }
 // An incomplete credit names App Remote's observation, a complete one the Web API's.
 for(const entry of recordings)
  assert.equal(entry.request.metadata.artists_complete===false,entry.request.metadata.observation==='app_remote',entry.id);
});
test('a duration allowance is named only where the reviewed source needs it, and is honored as written',()=>{
 for(const entry of recordings) {
  const gap=Math.abs(entry.source.duration-entry.request.metadata.duration_ms/1000);
  if(entry.shortClock) {
   assert.equal(entry.durationAllowance,undefined);
   const {catalogDurationMS,lineReference}=entry.shortClock;
   assert.ok(gap>3&&Math.abs((lineReference?.durationMS??entry.source.duration*1000)-catalogDurationMS)<=500,entry.id);
   if(lineReference) {
    assert.ok(entry.source.duration*1000<catalogDurationMS-500);
    assert.equal(lineReference.provider,'lrclib');
    assert.ok(lineReference.anchors.length>=8);
    assert.ok(lineReference.anchors[0][0]<entry.shortClock.cues/4);
    assert.ok(lineReference.anchors.at(-1)[0]>entry.shortClock.cues*3/4);
   }
   const request=requestFor(entry.request);
   for(const duration of [request.duration-0.001,request.duration+0.001,entry.shortClock.catalogDurationMS/1000])
    assert.equal(reviewedSpotifySourceID({...request,duration},entry.source.provider),null,entry.id);
   continue;
  }
  if(entry.durationAllowance===undefined){assert.ok(gap<=0.5,entry.id);continue;}
  // A malformed allowance would fall back to 0.5 s silently; the registry names valid ones only.
  assert.equal(reviewedDurationAllowance(entry),entry.durationAllowance,entry.id);
  assert.ok(gap>0.5&&gap<=entry.durationAllowance,entry.id);
 }
});

test('a timing default identifies an exact QRC and changes its clock',()=>{
 for(const entry of registry.recordings.filter(e=>e.timingDefault)) {
  const {revision,offsetMS}=entry.timingDefault;
  assert.equal(entry.source.provider,'qq',entry.id);
  assert.equal(entry.shortClock,undefined,entry.id);
  assert.match(revision,/^[a-f0-9]{64}$/,entry.id);
  assert.ok(Number.isSafeInteger(offsetMS)&&offsetMS!==0&&Math.abs(offsetMS)<=30000,entry.id);
 }
});
