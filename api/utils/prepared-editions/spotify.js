import {createRequire} from 'node:module';
import {reviewed} from './onboarding-pins.js';
import {fail} from './core.js';
import {shiftReviewedQRC,spotifyTimingDefault} from '../spotify-reviewed-source.js';
import {validVocalTiming} from '../vocal-timing.js';
import {spotifyRecording,spotifyRequestHash,spotifySearchRequest,sourceCapsule,spotifyBinding} from '../song-library/spotify-recording.js';

const require=createRequire(import.meta.url);
const samples=require('../../data/spotify-starters.json');

// The observed ID is the only join key. No guesses from a linked-from ID,
// localized credits, storefront or search. The Canadian key locates the
// published edition; it says nothing about listener territory.
export function spotifySample(input) {
 if(input.spotify===undefined)return null;
 if(input.variant!==undefined||input.songID!==undefined)fail();
 const recording=spotifyRecording(input.spotify),sample=samples[recording.item_id];
 if(!sample||recording.requested_item_id&&recording.requested_item_id!==recording.item_id
   ||Math.abs(recording.metadata.duration_ms-sample.durationMS)>1)fail('variant_unavailable',403);
 const variant={provider:'apple',catalogID:sample.songID.split('-')[1],storefront:'ca'};
 return {recording,variant,songID:sample.songID};
}

export function bindSampleGrant(grant,row,sample) {
 if(!sample)return grant;
 const {bundle}=row;
 if(bundle.songID!==sample.songID||bundle.rights.policy!=='onboarding-46'||!bundle.rights.worldwide
  ||Math.abs(bundle.display.duration*1000-sample.recording.metadata.duration_ms)>3000)fail('variant_unavailable',403);
 return {...grant,spotifyRequestHash:spotifyRequestHash(sample.recording)};
}

// Render only the pinned independent lyric sheet. The publication keeps its
// original study IDs and readings. This derivative never enters lyric_requests.
export function spotifyDocument(artifact,{recording,songID}) {
 if(artifact.id!==reviewed[songID]?.[0])fail('variant_unavailable',403);
 const document=artifact.content;
 const {selectionRevision,structure}=document;
 const response=structuredClone(document.response),m=response.metadata;
 delete m.catalog_resolution;
 delete m.recording_match;
 delete response.provider_translation;
 if(response.song_details)delete response.song_details.catalog_id;
 m.selection_revision=selectionRevision;
 const timing=m.lyric_timing={...m.lyric_timing,provider:'spotify',recordingID:recording.item_id};
 const target=spotifySearchRequest(recording),entry=spotifyTimingDefault(target);
 if(entry){
  const shifted=shiftReviewedQRC({lines:response.lines,timingSource:timing,durationResolution:timing.durationResolution,
   partial:response.quality.partial,instrumental:response.quality.instrumental},response.song,target,entry,m.timing_correction);
  if(!shifted)fail('variant_unavailable',403);
  response.lines=shifted.lyrics.lines;
  m.timing_correction=shifted.timingCorrection;
 }
 for(const line of response.lines){
  // 喜歡妳 has a trailing line hold beyond Spotify's end. Shorten only
  // the hold. A measured segment outside the recording still fails.
  if(line.vocalTiming?.end>target.duration)line.vocalTiming.end=target.duration;
  if(!validVocalTiming(line,{duration:target.duration}))fail('variant_unavailable',403);
 }
 const binding=spotifyBinding(recording,sourceCapsule(response),selectionRevision,response,{durable:true});
 if(!binding.synchronizationEligible)fail('variant_unavailable',403);
 const {documentID:id,sourceHash,recordingKey,textRevision,timingRevision,readingRevision}=binding;
 return {id,sourceHash,recordingKey,textRevision,timingRevision,readingRevision,selectionRevision,
  structure,response,recordingBinding:binding};
}
