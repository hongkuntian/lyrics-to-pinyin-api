import {validLyricStructure} from './lyric-annotations.js';

const meaningful=text=>Array.from(text??'').filter(character=>/[\p{L}\p{N}]/u.test(character)).length;
const quarantinedSources=new Set(['kugou:468823329']);
const provider=value=>String(value??'').toLowerCase().replace(/api$/,'');
export const SOURCE_DURATION_OVERRUN='source_duration_overrun';

function sourceDurationOverrun(structure,lines,sourceDuration,playbackDuration) {
 if(![sourceDuration,playbackDuration].every(duration=>Number.isFinite(duration)&&duration>0)
  ||!Array.isArray(structure?.sourceRows)||!Array.isArray(structure?.occurrences))return false;
 // Allow the same three seconds as recording admission. Two distinct cues
 // beyond both durations indicate that the entire sheet may use another edit.
 const limit=Math.max(sourceDuration,playbackDuration)+3;
 let first;
 for(const occurrence of structure.occurrences) {
  const time=structure.sourceRows[occurrence?.sourceIndex]?.timestamp;
  if(!Number.isFinite(time)||time<=limit)continue;
  if(first===undefined)first=time;
  else if(first!==time)return validLyricStructure(structure,lines.map(line=>({original:line.original??line.text})));
 }
 return false;
}

export function timingRejectionReason(candidate) {
 const {song,lyrics,api,target,recordingTarget,timingCorrection}=candidate??{},lines=lyrics?.lines??[];
 if(!lines.some(line=>line.timestamp!=null||line.vocalTiming))return null;
 const source=provider(lyrics?.source??api?.name??song?.source);
 if(quarantinedSources.has(`${source}:${song?.id??lyrics?.songId}`))return 'quarantined_source';
 if((source==='lrclib'||source==='lrc')&&timingCorrection?.status!=='replacement'
  &&timingCorrection?.basis!=='recording_listening_review'
  &&sourceDurationOverrun(lyrics.lyricStructure,lines,song?.duration,(recordingTarget??target)?.duration))return SOURCE_DURATION_OVERRUN;
 let comparable=0,collapsed=0,meaningfulCues=0,tinyCues=0;
 for(let index=0;index<lines.length;index++){
  const row=lines[index],characters=meaningful(row.text??row.original);
  const stop=row.vocalTiming?.end??lines[index+1]?.timestamp;
  if(characters>=8&&Number.isFinite(row.timestamp)&&Number.isFinite(stop)&&stop>row.timestamp){
   comparable++;
   if(stop-row.timestamp<0.25&&characters/(stop-row.timestamp)>80)collapsed++;
  }
  for(const cue of row.vocalTiming?.segments??[]){
   if(!meaningful(cue.text))continue;
   meaningfulCues++;
   if(cue.end>cue.start&&cue.end-cue.start<=0.020001)tinyCues++;
  }
 }
 if(collapsed>=3&&collapsed/Math.max(1,comparable)>=0.15)return 'collapsed_lyric_rows';
 if(collapsed>=2&&tinyCues>=12&&tinyCues/Math.max(1,meaningfulCues)>=0.5)return 'collapsed_vocal_cues';
 return null;
}
export function qualifyLyricTiming(candidate) {
 const reason=timingRejectionReason(candidate);
 if(!reason)return candidate;
 const {timingSource,durationResolution,...lyrics}=candidate.lyrics;
 return {...candidate,lyrics:{...lyrics,lines:lyrics.lines.map(({vocalTiming,...row})=>({...row,timestamp:null}))},
  timingCorrection:{id:reason===SOURCE_DURATION_OVERRUN?'temporal-plausibility-2':'temporal-plausibility-1',status:'untimed_fallback',reason}};
}
export function responseTimingRejectionReason(response,playbackDuration) {
 const source=response?.song_details?.source??response?.metadata?.source??response?.song?.source;
 return timingRejectionReason({song:{...response?.song,id:response?.song_details?.source_id??response?.song?.id},
  target:{duration:playbackDuration},timingCorrection:response?.metadata?.timing_correction,
  lyrics:{source,lines:response?.lines??[],lyricStructure:response?.metadata?.lyric_structure??response?.lyric_structure}});
}

export function responseTimingNeedsRefresh(response,playbackDuration) {
 return Boolean(responseTimingRejectionReason(response,playbackDuration));
}
