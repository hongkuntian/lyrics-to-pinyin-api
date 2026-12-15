import {validVocalTiming} from './vocal-timing.js';
import {createRequire} from 'node:module';
import {normalizeRecordingText,normalizedAlbum,sameRecordingVersions} from './recording-match.js';

// Independent provider evidence only. Apple catalog admission and lyric bodies
// are never transferred to a Spotify request.
const require=createRequire(import.meta.url);
// Each approved observation keeps its own credit, duration and flags.
// Share one decision for the same playback ID and independent source.
const recordings=require('../data/spotify-reviewed-sources.json').recordings.flatMap(entry=>
 [entry,...(entry.additionalMetadata??[]).map(metadata=>({...entry,request:{...entry.request,metadata}}))]);
export const SPOTIFY_REVIEWED_SOURCE_CAPABILITY='reviewed-spotify-source-1';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const within=(a,b,limit)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=limit;
const close=(a,b)=>within(a,b,0.5);
// How far a reviewed source's duration may sit from the request's: 0.5 s,
// unless the entry names `durationAllowance` for a reviewed pressing of the
// same performance that runs a little shorter or longer (QQ also lists whole
// seconds). The allowance stays inside the ordinary Spotify gate (3 s); any
// other value fails closed to 0.5 s. The source's own duration is always
// pinned to the reviewed listing within 0.5 s.
export const reviewedDurationAllowance=entry=>{
 const value=entry?.durationAllowance;
 return typeof value==='number'&&Number.isFinite(value)&&value>0.5&&value<=3?value:0.5;
};
const requestSignature=r=>({itemID:r.recordingItemID,title:r.title,artists:r.creditedArtistNames,
 artistIDs:r.creditedArtistIDs??null,album:r.album??null,duration:r.duration,isrc:r.isrc??null,explicit:r.explicit??null});
const sourceSignature=s=>({provider:s.source,id:String(s.id),title:s.title,artist:s.artist,
 album:s.album,albumID:s.providerAlbumID,duration:s.duration,artists:s.creditedArtistNames,artistIDs:s.creditedArtistIDs,
 isrc:s.isrc??null,explicit:s.explicit??null});
// Some releases have a shorter outro on QQ too. In that case a reviewed
// catalog-length line sheet must independently anchor the exact QRC.
function matchesCatalog(clock,seconds) {
 const ref=clock.lineReference;
 if(!ref)return close(seconds,clock.catalogDurationMS/1000);
 return seconds*1000<clock.catalogDurationMS-500&&ref.provider==='lrclib'&&/^[1-9]\d*$/.test(ref.id)
  &&within(ref.durationMS,clock.catalogDurationMS,500)&&Array.isArray(ref.anchors)&&ref.anchors.length>=8
  &&ref.anchors[0][0]<clock.cues/4&&ref.anchors.at(-1)[0]>clock.cues*3/4;
}
// A listener-confirmed QRC can fit a shorter App Remote clock. Never
// apply the catalog tolerance to that observed duration or replace it.
function matchesClock(entry,request) {
 const m=entry.request.metadata,clock=entry.shortClock;
 if(entry.timingDefault)return !clock&&request.duration===m.duration_ms/1000
  &&same(request.creditedArtistIDs,m.artist_ids)&&request.isrc===m.isrc&&request.explicit===m.explicit;
 if(!clock)return close(request.duration,m.duration_ms/1000);
 return entry.source.provider==='qq'&&m.observation==='app_remote'&&request.creditedArtistsComplete===false
  &&entry.requiresArtistIDs===true&&m.artist_ids?.length===1
  &&request.duration===m.duration_ms/1000&&entry.source.duration>request.duration+3
  &&matchesCatalog(clock,entry.source.duration)&&/^[a-f0-9]{64}$/.test(clock.revision);
}
// The entry reviewed for this exact Spotify request at one provider (`netease`
// or `qq`). The request must carry the entry's credit as observed: App Remote's
// incomplete credit (`artists_complete: false`) or a complete credit. Artist
// IDs the request carries must be the reviewed ones; a request may leave them
// out unless the entry says `requiresArtistIDs` (song 2's complete credit at
// QQ). The NetEase 明天會更好 entry keeps `72b57db`'s binding without IDs.
function reviewFor(request,provider) {
 if(request?.recordingProvider!=='spotify')return null;
 return recordings.find(entry=>{
  const expected=entry.request,m=expected.metadata,complete=m.artists_complete!==false;
  return entry.source.provider===provider&&request.recordingItemID===expected.item_id
   &&request.album===m.album&&request.title===m.title
   &&matchesClock(entry,request)
   &&(request.creditedArtistsComplete!==false)===complete&&same(request.creditedArtistNames,m.artists)
   &&(request.creditedArtistIDs===undefined?entry.requiresArtistIDs!==true:same(request.creditedArtistIDs,m.artist_ids))
   &&(m.isrc===undefined||request.isrc===m.isrc)&&(m.explicit===undefined||request.explicit===m.explicit);
 })??null;
}
// The reviewed source ID for this exact Spotify request at one provider, or
// null.
export const reviewedSpotifySourceID=(request,provider)=>reviewFor(request,provider)?.source.id??null;
// Discovery hints omit the Spotify artist IDs. This lookup can order a
// manual search result, never satisfy reviewFor or bind a recording.
export function reviewedQQDetailTitle(hints,candidate) {
 if(candidate.provider!=='qq')return null;
 const entry=recordings.find(({request,source})=>{
  const m=request.metadata;
  return request.item_id===hints.spotifyItemID&&m.observation==='app_remote'
   &&m.title===hints.title&&m.album===hints.album&&m.duration_ms/1000===hints.duration
   &&same(hints.artists,m.artists)&&m.artists.length===1&&m.artists[0]===hints.artist
   &&source.provider==='qq'&&source.id===candidate.itemID&&source.duration===candidate.duration
   &&source.album===candidate.album&&[source.displayTitle,source.title].includes(candidate.title)
   &&candidate.artist===source.artists.map(a=>a.name).join(' & ');
 });
 return entry?.source.title??null;
}
const label=value=>typeof value==='string'&&value?normalizeRecordingText(value):null;
// The whole reviewed listing in a fresh read, as the provider returned it
// (`listing`): QQ's display title and its subtitle (`《神话》电影主题曲`) name
// the work and its medium, so a read that changes, blanks or leaves out either
// is another listing. Checked when binding; the bound evidence then pins the
// source signature.
const sameListing=(listing,expected)=>(listing.subtitle||null)===(expected.subtitle??null)
 &&(expected.displayTitle===undefined||label(listing.displayTitle)!==null&&label(listing.displayTitle)===label(expected.displayTitle));
function matchesSource(song,request,entry) {
 const expected=entry.source;
 return song.source===expected.provider&&String(song.id)===expected.id&&song.providerAlbumID===expected.albumID
  &&typeof song.title==='string'&&normalizeRecordingText(song.title)===normalizeRecordingText(expected.title)
  &&typeof song.album==='string'&&normalizedAlbum(song.album)===normalizedAlbum(expected.album)
  &&song.artist===expected.artists.map(a=>a.name).join(' & ')
  &&same(song.creditedArtistNames,expected.artists.map(a=>a.name))
  &&same(song.creditedArtistIDs,expected.artists.map(a=>a.id))
  &&sameRecordingVersions(song,request)
  &&(entry.shortClock?song.duration===expected.duration
   :close(song.duration,expected.duration)&&within(song.duration,request.duration,reviewedDurationAllowance(entry)))
  &&!(song.isrc&&request.isrc&&song.isrc!==request.isrc)
  &&!(typeof song.explicit==='boolean'&&typeof request.explicit==='boolean'&&song.explicit!==request.explicit);
}
// Binds a freshly read source to its reviewed entry. `listing` is what the
// provider just returned for it: the album ID, and QQ's original display title
// (`track_info.title`) and subtitle.
export function bindReviewedSpotifySource(song,listing,request) {
 const entry=reviewFor(request,song.source);if(!entry)return song;
 const candidate={...song,providerAlbumID:String(listing?.albumID)};
 if(!sameListing(listing??{},entry.source)||!matchesSource(candidate,request,entry))return song;
 candidate.artistAliasEvidence={version:1,policy:SPOTIFY_REVIEWED_SOURCE_CAPABILITY,reviewID:entry.id,
  request:requestSignature(request),source:sourceSignature(candidate)};
 return candidate;
}
// Whether `song` is the reviewed source bound to this exact request.
export const reviewedSpotifySource=(song,request)=>recoveredReviewedSpotifyNames(song,request)!==null;
export function recoveredReviewedSpotifyNames(song,request) {
 try {
  const evidence=song.artistAliasEvidence,entry=reviewFor(request,song.source);
  if(!entry||evidence?.version!==1||evidence.policy!==SPOTIFY_REVIEWED_SOURCE_CAPABILITY||evidence.reviewID!==entry.id
   ||!same(evidence.request,requestSignature(request))||!same(evidence.source,sourceSignature(song))
   ||!matchesSource(song,request,entry))return null;
  return [...request.creditedArtistNames];
 }catch{return null;}
}

// Pairs are the zero-based QRC segment and the independent line start
// in ms. Index by segment because the two sheets break lines differently.
function matchesLineReference(clock,lines) {
 const ref=clock.lineReference;
 if(!ref)return true;
 const cues=lines.flatMap(l=>l.vocalTiming.segments);
 return ref.anchors.every(([cue,ms],i,anchors)=>Number.isSafeInteger(cue)&&Number.isSafeInteger(ms)
  &&(!i||cue>anchors[i-1][0]&&ms>anchors[i-1][1])&&within(cues[cue]?.start*1000,ms,500));
}

// The listing alone cannot admit a different sheet for a shortened clock.
// Check the original QRC revision and every emitted cue on fresh and saved reads.
export function validReviewedClockSheet(song,request,timing,lines) {
 if(request.recordingProvider!=='spotify'||!(song?.duration>request.duration+3))return true;
 const entry=reviewFor(request,song.source);
 if(!entry?.shortClock)return false;
 return reviewedSpotifySource(song,request)&&timing?.source==='qq:'+entry.source.id+':qrc'
  &&timing.revision===entry.shortClock.revision&&Array.isArray(lines)&&lines.length===entry.shortClock.rows
  &&lines.every(line=>validVocalTiming(line,{duration:request.duration}))
  &&lines.reduce((n,line)=>n+line.vocalTiming.segments.length,0)===entry.shortClock.cues
  &&matchesLineReference(entry.shortClock,lines);
}

// An optional default is a decision about one measured edition. The existing
// review supplies both the playback identity and the independent listing.
export function spotifyTimingDefault(request) {
 const entry=reviewFor(request,'qq');
 return entry?.timingDefault?entry:null;
}

const correctionFor=entry=>({basis:'reviewed_offset',status:'replacement',id:entry.id,
 offset_ms:entry.timingDefault.offsetMS,source_fingerprint:entry.timingDefault.revision});

// Only fresh, qualified provider lines enter here. Preserve the original
// sourceRows and QRC digest. The Spotify binding hashes the shifted output.
export function applySpotifyTimingDefault(candidate,entry) {
 const {lyrics,song,target}=candidate;
 if(!reviewedSpotifySource(song,target))return null;
 const shifted=shiftReviewedQRC(lyrics,song,target,entry,candidate.timingCorrection);
 return shifted&&{...candidate,...shifted};
}

// A published sample has its own immutable source approval. Both paths
// require the exact reviewed QRC revision and the same two clock bounds.
export function shiftReviewedQRC(lyrics,song,target,entry,priorCorrection) {
 const {revision,offsetMS}=entry.timingDefault;
 if(lyrics.partial||lyrics.instrumental||priorCorrection||String(song.id)!==entry.source.id
  ||lyrics.timingSource?.source!=='qq:'+entry.source.id+':qrc'||lyrics.timingSource.revision!==revision
  ||!Number.isSafeInteger(offsetMS)||offsetMS===0||Math.abs(offsetMS)>30000)return null;
 const shift=seconds=>(Math.round(seconds*1000)+offsetMS)/1000;
 const move=cue=>({...cue,start:shift(cue.start),end:shift(cue.end),
  ...(cue.syllables?{syllables:cue.syllables.map(move)}:{})});
 const lines=[];
 for(const line of lyrics.lines) {
  if(!line.vocalTiming)return null;
  const {end,segments}=line.vocalTiming;
  const adjusted={...line,timestamp:shift(line.timestamp),vocalTiming:{...line.vocalTiming,end:shift(end),segments:segments.map(move)}};
  if(!validVocalTiming(adjusted,{duration:target.duration})
   ||!validVocalTiming(adjusted,{duration:song.duration,durationResolution:lyrics.durationResolution}))return null;
  lines.push(adjusted);
 }
 return {lyrics:{...lyrics,lines},timingCorrection:correctionFor(entry)};
}

export function validSpotifyTimingDefault(candidate,request,response) {
 const entry=spotifyTimingDefault(request),timing=response.metadata?.lyric_timing;
 return Boolean(entry&&reviewedSpotifySource(candidate,request)&&same(response.metadata.timing_correction,correctionFor(entry))
  &&String(response.song.id)===entry.source.id&&timing?.source==='qq:'+entry.source.id+':qrc'
  &&timing.revision===entry.timingDefault.revision&&response.lines.every(line=>validVocalTiming(line,{duration:request.duration})));
}
