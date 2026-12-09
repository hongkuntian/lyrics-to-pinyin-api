import {primaryLineRevision,validCorroboratedTiming} from './corroborated-word-timing.js';
import {validTimingProvenance} from './vocal-timing.js';

const dayMS=24*60*60*1000;
const primaryResponses=new WeakMap();
export const rememberCorroborationPrimary=(response,primary)=>primaryResponses.set(response,primary);
export const corroborationPrimaryResponse=response=>primaryResponses.get(response);

export function validCorroboratedResponse(response,recording) {
  const timing=response?.metadata?.lyric_timing,proof=timing?.corroboration;
  if(!proof||!response.song||!validTimingProvenance(timing)||timing.provider!=='spotify'||timing.durationResolution!==undefined
    ||recording&&(recording.provider!=='spotify'||timing.recordingID!==recording.item_id)
    ||!['netease','NeteaseAPI'].includes(response.metadata.source)
    ||response.quality?.synced!==true||response.quality.partial||response.quality.instrumental)return false;
  return validCorroboratedTiming({lines:response.lines,timing,primaryID:response.song.id,
    primaryDurationMS:Math.round(response.song.duration*1000),targetDurationMS:recording?recording.metadata?.duration_ms:proof.targetDurationMS});
}

// A donor clock always needs the full proof, including when a stored object
// has lost the optional proof field but still names another NetEase source.
export function permitsSpotifyTiming(response,recording,sourceVersion=3) {
  const metadata=response?.metadata,timing=metadata?.lyric_timing;
  const donor=typeof timing?.source==='string' && timing.source.startsWith('netease:')
    && timing.source.split(':')[1]!==String(response.song?.id);
  if (!(donor || metadata?.corroboration_verified_at_ms!==undefined || (timing && Object.hasOwn(timing,'corroboration'))))return true;
  return sourceVersion===3 && validCorroboratedResponse(response,recording) && remainingCorroborationMs(response)>0;
}

// A cache write or durable pointer check cannot extend an earlier provider observation.
export function remainingCorroborationMs(response,now=Date.now()) {
  const verified=response?.metadata?.corroboration_verified_at_ms;
  if(!Number.isSafeInteger(verified)||verified<=0||verified>now)return 0;
  return Math.max(0,verified+dayMS-now);
}

export function canRetainCorroboratedResponse(previous,incoming,recording,now=Date.now()) {
  if(!validCorroboratedResponse(previous,recording)||remainingCorroborationMs(previous,now)<=0
    ||incoming?.metadata?.corroboration_check!=='inconclusive'||incoming.metadata.lyric_timing!=null
    ||!['netease','NeteaseAPI'].includes(incoming.metadata.source)
    ||incoming.quality?.synced!==true||incoming.quality.partial||incoming.quality.instrumental
    ||!Array.isArray(incoming.lines)||incoming.lines.some(l=>!l||l.vocalTiming!=null||!Number.isFinite(l.timestamp)))return false;
  const proof=previous.metadata.lyric_timing.corroboration;
  return String(incoming.song?.id)===proof.primaryID&&Math.round(incoming.song.duration*1000)===proof.primaryDurationMS
    &&primaryLineRevision(incoming.lines,incoming.lines.map(l=>Math.round(l.timestamp*1000)))===proof.primaryRevision;
}
