import {validCorroboratedTiming} from './corroborated-word-timing.js';
import {validCorroboratedResponse} from './spotify-corroboration-cache.js';
import {lyricScriptFit,isLatinScriptFallback} from './lyric-script.js';
import {timingRejectionReason,responseTimingNeedsRefresh} from './timing-plausibility.js';
import {needsCompletenessDiscovery,qualifyLyricCompleteness} from './lyric-completeness.js';
export function timingQuality(candidate) {
 const lines=candidate?.lyrics?.lines??[],duration=candidate?.song?.duration;
 const bounds={duration:duration??MAX_LYRIC_SECONDS,durationResolution:sourceDurationResolution(candidate?.lyrics,candidate?.song?.id)};
 const times=lines.map(l=>l.timestamp),valid=times.filter(t=>validTimingTimestamp(t,bounds));
 const ordered=valid.every((t,i)=>!i||t>=valid[i-1]);
 const malformed=times.some(t=>t!=null&&!validTimingTimestamp(t,bounds));
 const coverage=lines.length?valid.length/lines.length:0;
 const admitted=!candidate?.lyrics?.timingSource?.corroboration||measuredSource(candidate);
 const usable=admitted&&!timingRejectionReason(candidate)&&!malformed&&ordered&&coverage>=0.8&&new Set(valid).size>=Math.min(2,lines.length);
 return {usable,coverage,alignment:candidate?.timingCorrection?.basis==='recording_listening_review'?'listening_reviewed':'provider'};
}
export function chooseLyricCandidate(current,candidate) {
 if(!current)return candidate;if(!candidate)return current;
 if(candidate.lyrics.instrumental)return current;
 if(current.lyrics.instrumental)return candidate;
 const currentScript=lyricScriptFit(current),candidateScript=lyricScriptFit(candidate);
 if(currentScript===-1&&candidateScript===1)return candidate;
 if(currentScript===1&&candidateScript===-1)return current;
 const currentPartial=qualifyLyricCompleteness(current,candidate).lyrics.partial;
 const candidatePartial=qualifyLyricCompleteness(candidate,current).lyrics.partial;
 if(Boolean(currentPartial)!==Boolean(candidatePartial))return currentPartial?candidate:current;
 const a=timingQuality(current),b=timingQuality(candidate);
 if(a.usable!==b.usable)return b.usable?candidate:current;
 return current;
}
import {validVocalTiming,validSourceTiming,validTimingProvenance,vocalCoverage,sourceDurationResolution,validTimingTimestamp,MAX_LYRIC_SECONDS} from './vocal-timing.js';
export const VOCAL_SELECTION_CAPABILITY='measured-vocal-selection-7:outer-whitespace-1:qrc-literal-ampersands-1:qrc-rights-notice-1:kugou-krc-3:qq-qrc-4:plain-word-window-2:native-script-2:temporal-plausibility-1:ja-reading-2:corroborated-completeness-1:soundtrack-brackets-1:release-equivalence-3:qq-legacy-primary-1';

// A provider capability grants a lookup opportunity, never timing authority.
// Only validated cues from the selected source's own recording may outrank LRC.
function measuredSource(candidate) {
 const {lyrics,song,target}=candidate??{};
 const timing=lyrics?.timingSource;
 if(!timing?.corroboration)return validSourceTiming(lyrics,song?.id);
 return target?.recordingProvider==='spotify'&&lyrics.source==='netease'&&String(lyrics.songId)===String(song?.id)
   &&validCorroboratedTiming({lines:lyrics.lines,timing,primaryID:song.id,
     primaryDurationMS:Math.round(song.duration*1000),targetDurationMS:Math.round(target.duration*1000)});
}

export function hasMeasuredVocalTiming(candidate) {
 const {song,lyrics}=candidate??{};
 return !timingRejectionReason(candidate)&&measuredSource(candidate)
  && lyrics.lines.some(line=>validVocalTiming(line,{duration:song.duration??MAX_LYRIC_SECONDS,durationResolution:sourceDurationResolution(lyrics,song.id)}));
}
export function measuredVocalCoverage(candidate) {
 return vocalCoverage(candidate?.lyrics?.lines,{duration:candidate?.song?.duration??MAX_LYRIC_SECONDS,
  durationResolution:sourceDurationResolution(candidate?.lyrics,candidate?.song?.id),
   provenance:!timingRejectionReason(candidate)&&measuredSource(candidate)});
}
export const hasCompleteMeasuredVocalTiming=candidate=>measuredVocalCoverage(candidate).complete;
export const measuredSelectionProtected=candidate=>timingQuality(candidate).alignment==='listening_reviewed'
 ||candidate?.timingCorrection?.status==='replacement';

// Readable rows and complete measured words are separate acquisition goals.
// Use the same stopping rule for catalog names and freshly validated ID hints.
export function needsTimingDiscovery(candidate,{measured=true}={}) {
 if(!candidate)return true;
 if(candidate.lyrics.instrumental)return false;
 if(isLatinScriptFallback(candidate))return true;
 if(needsCompletenessDiscovery(candidate))return true;
 if(measuredSelectionProtected(candidate))return false;
 return candidate.lyrics.partial||!timingQuality(candidate).usable
  ||(measured&&!hasCompleteMeasuredVocalTiming(candidate));
}

// A readable positive must not hide a recoverable word-timing miss for a day.
// Apply the same lifetime to memory, canonical and persistent response caches.
// A response's song is the provider's recording. Its duration bounds the
// provider's timing, and lyric_timing's durationResolution (QQ's whole
// seconds) and corroboration proof describe that duration only. The library
// passes the requested recording's playback length separately: it decides
// whether the sheet is an excerpt, never whether the timing is valid.
export function lyricResponseLifetimeMs(response,playbackDuration) {
 if(responseTimingNeedsRefresh(response))return 300000;
 if(isLatinScriptFallback(response))return 300000;
 if(needsCompletenessDiscovery({song:response.song,target:{duration:playbackDuration},
  lyrics:{...response.quality,lines:(response.lines??[]).map(line=>({...line,text:line.original}))}}))return 300000;
 if(response.quality?.partial===true||(response.quality?.synced===false&&response.quality?.instrumental!==true))return 300000;
 if(response.metadata?.word_timing_upgrade_supported===true) {
  const timing=response.metadata.lyric_timing;
  const complete=vocalCoverage((response.lines??[]).map(line=>({...line,text:line.original})),{
   duration:response.song?.duration??MAX_LYRIC_SECONDS,durationResolution:timing?.durationResolution??0,
   provenance:timing?.corroboration?validCorroboratedResponse(response):validTimingProvenance(timing)&&timing.source.split(':')[1]===String(response.song?.id)}).complete;
  if(!complete)return 300000;
 }
 return 86400000;
}

export function chooseMeasuredLyricCandidate(current,candidate) {
 const selected=chooseLyricCandidate(current,candidate);
 if(selected!==current || !current || !candidate)return selected;
 if(qualifyLyricCompleteness(current,candidate).lyrics.partial || qualifyLyricCompleteness(candidate,current).lyrics.partial
  || current.lyrics.instrumental || candidate.lyrics.instrumental)return current;
 if(lyricScriptFit(current)===1&&isLatinScriptFallback(candidate))return current;
 const a=timingQuality(current),b=timingQuality(candidate);
 if(a.usable&&b.usable&&!measuredSelectionProtected(current)) {
  const left=measuredVocalCoverage(current),right=measuredVocalCoverage(candidate);
  const gain=right.covered*Math.max(1,left.total)-left.covered*Math.max(1,right.total);
  if(gain>0||gain===0&&right.covered>0&&current.lyrics.timingSource?.corroboration&&!candidate.lyrics.timingSource?.corroboration)return candidate;
 }
 return current;
}
