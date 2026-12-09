import {createHash} from 'node:crypto';
import {validVocalTiming,validSourceTiming,vocalCoverage,MAX_LYRIC_SECONDS} from './vocal-timing.js';
import {timingRejectionReason} from './timing-plausibility.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const rowText=row=>row.original??row.text;
const ms=value=>Math.round(value*1000);
const duration=value=>Number.isSafeInteger(value)&&value>0&&value<=MAX_LYRIC_SECONDS*1000;
const sourceID=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value);
const revision=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const proofKeys=['version','primaryID','primaryDurationMS','targetDurationMS','donorDurationMS','primaryStartsMS','primaryRevision','timelineRevision'];
const segmentTuple=s=>[s.text,s.utf16Start,s.utf16Length,ms(s.start),ms(s.end),s.syllables?.map(segmentTuple)??null];
const exactMS=value=>Number.isFinite(value)&&value===ms(value)/1000;

export const primaryLineRevision=(lines,startsMS=lines.map(line=>ms(line.timestamp)))=>hash(['primary-line-anchors-ms-1',lines.map((line,i)=>[rowText(line),startsMS[i]])]);
export const performedTimelineRevision=lines=>hash(['performed-timeline-ms-1',lines.map(line=>[rowText(line),ms(line.timestamp),ms(line.vocalTiming.end),line.vocalTiming.segments.map(segmentTuple)])]);

function usableStarts(starts,bound,targetDurationMS) {
 return starts.every((t,i)=>Number.isSafeInteger(t)&&t>=0&&t<=bound&&(!i||t>starts[i-1]))
  &&starts.at(-1)-starts[0]>=Math.max(60000,targetDurationMS/2);
}

// A separate path for a provider-owned measured sheet corroborated by an
// admitted Spotify primary. The normal single-source validator stays strict.
export function validCorroboratedTiming({lines,timing,primaryID,primaryDurationMS,targetDurationMS}={}) {
 const proof=timing?.corroboration,donor=/^netease:([1-9]\d{0,19}):yrc$/.exec(timing?.source??'')?.[1];
 if(!proof||proof.version!==1||Object.keys(proof).some(key=>!proofKeys.includes(key))
  ||!sourceID(proof.primaryID)||proof.primaryID!==String(primaryID)||!donor||donor===proof.primaryID
  ||!revision(timing.revision)||timing.durationResolution!==undefined||timing.version!==undefined&&timing.version!==1
  ||timing.provider!==undefined&&(timing.provider!=='spotify'||!/^[a-zA-Z0-9]{22}$/.test(timing.recordingID??''))
  ||![primaryDurationMS,targetDurationMS,proof.donorDurationMS].every(duration)
  ||primaryDurationMS!==proof.primaryDurationMS||targetDurationMS!==proof.targetDurationMS
  ||Math.abs(primaryDurationMS-targetDurationMS)>500
  ||Math.abs(proof.donorDurationMS-targetDurationMS)<=3000||Math.abs(proof.donorDurationMS-targetDurationMS)>8000
  ||!Array.isArray(lines)||lines.length<8||lines.length>250||!Array.isArray(proof.primaryStartsMS)||proof.primaryStartsMS.length!==lines.length
  ||!usableStarts(proof.primaryStartsMS,Math.min(primaryDurationMS,targetDurationMS),targetDurationMS))return false;
 const bound=Math.min(targetDurationMS,proof.donorDurationMS,primaryDurationMS)/1000;
 const validTimes=s=>exactMS(s.start)&&exactMS(s.end)&&(!s.syllables||s.syllables.every(child=>exactMS(child.start)&&exactMS(child.end)));
 if(!lines.every((line,i)=>line&&validVocalTiming(line,{duration:bound})&&exactMS(line.timestamp)&&exactMS(line.vocalTiming.end)
  &&typeof rowText(line)==='string'&&/[\p{L}\p{N}]/u.test(rowText(line))
  &&Math.abs(ms(line.timestamp)-proof.primaryStartsMS[i])<=400
  &&(i===0||lines[i-1].vocalTiming.end<=line.timestamp)
  &&line.vocalTiming.segments.every(validTimes)))return false;
 return usableStarts(lines.map(line=>ms(line.timestamp)),ms(bound),targetDurationMS)
  &&new Set(lines.map(rowText)).size>=4&&vocalCoverage(lines,{duration:bound}).complete
  &&!timingRejectionReason({song:{id:donor,duration:bound},lyrics:{source:'netease',lines}})
  &&primaryLineRevision(lines,proof.primaryStartsMS)===proof.primaryRevision
  &&performedTimelineRevision(lines)===proof.timelineRevision;
}

function plainPerformedSheet(sheet) {
 const structure=sheet?.lyricStructure;
 return sheet&&!sheet.partial&&!sheet.instrumental&&structure?.speakers.length===0&&structure.annotations.length===0
  &&structure.occurrences.length===sheet.lines.length&&structure.sourceRows.length===sheet.lines.length
  &&structure.occurrences.every((o,i)=>o.sourceIndex===i&&o.lyricText===sheet.lines[i].text
    &&o.speakerID===null&&!o.sourcePrefix&&!o.startsTurn);
}

export function canCorroboratePrimary(baseline,best,request) {
 if(!plainPerformedSheet(baseline)||baseline.lines.length<8||baseline.lines.length>250
  ||!baseline.lines.every(l=>!l.vocalTiming&&exactMS(l.timestamp)&&/[\p{L}\p{N}]/u.test(l.text))
  ||new Set(baseline.lines.map(l=>l.text)).size<4||timingRejectionReason({song:best,lyrics:baseline}))return false;
 return usableStarts(baseline.lines.map(l=>ms(l.timestamp)),ms(Math.min(best.duration,request.duration)),ms(request.duration));
}

export function corroboratedSheet({best,baseline,donor,lyrics,request}) {
 if(!plainPerformedSheet(lyrics)||!validSourceTiming(lyrics,donor.id)||baseline.lines.length!==lyrics.lines.length
  ||!lyrics.lines.every((line,i)=>line.vocalTiming&&line.text===baseline.lines[i].text))return null;
 const primaryStartsMS=baseline.lines.map(line=>ms(line.timestamp));
 const proof={version:1,primaryID:String(best.id),primaryDurationMS:ms(best.duration),targetDurationMS:ms(request.duration),donorDurationMS:ms(donor.duration),
  primaryStartsMS,primaryRevision:primaryLineRevision(baseline.lines,primaryStartsMS),timelineRevision:performedTimelineRevision(lyrics.lines)};
 const timingSource={...lyrics.timingSource,corroboration:proof};
 if(!validCorroboratedTiming({lines:lyrics.lines,timing:timingSource,primaryID:best.id,primaryDurationMS:proof.primaryDurationMS,targetDurationMS:proof.targetDurationMS}))return null;
 return {...baseline,lines:lyrics.lines,timingSource,corroborationPrimary:best.lyricsData,
  lyricStructure:{...baseline.lyricStructure,sourceRows:baseline.lyricStructure.sourceRows.map((row,i)=>({...row,timestamp:lyrics.lines[i].timestamp}))}};
}
