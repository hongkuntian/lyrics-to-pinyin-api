import {BaseMusicAPI} from './base.js';
import {fetchJSON} from '../utils/fetch-json.js';
import {parseLRC} from '../utils/lrc.js';
import {findRecording,findLyricsRecording,preferTimedLyrics,usableLineTiming,recordingScore,searchTitle,japaneseThemeSearchTitle,sameRecordingNames,recordingNames,RecordingMismatchError} from '../utils/recording-match.js';
import chinese from 'chinese-conv';
import {cleanLyrics,hasUsableLyrics} from '../utils/lyric-quality.js';
import {isRejectedLyrics,isRejectedRecordingLyrics} from '../utils/rejected-lyrics.js';
import {simplifyRecordingScript} from '../utils/recording-script.js';
import {isLatinScriptFallback} from '../utils/lyric-script.js';
import {needsCompletenessDiscovery,qualifyLyricCompleteness} from '../utils/lyric-completeness.js';
import {buildArtistDiscoveryEvidence} from '../utils/artist-discovery.js';
export class LRCAPI extends BaseMusicAPI {
  constructor({rejectLyrics=isRejectedLyrics,rejectRecordingLyrics=isRejectedRecordingLyrics}={}) { super('LRCAPI',['zh','yue','en','ja','ko','ru']); this.baseURL='https://lrclib.net/api'; this.rejectLyrics=rejectLyrics; this.rejectRecordingLyrics=rejectRecordingLyrics; this.languageAgnosticDiscovery=true; }
  // Search accepts Unicode metadata independently of reading-aid coverage.
  // This is discovery capability, not a promise that a transcript exists.
  supportsLanguage(language) { return typeof language==='string' && /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language); }
  async searchSong(artist,title,context={}) {
    const request={artist,title,...context}, records=new Map();
    const queryArtist=context.artistSearchNames?.join(' & ')??artist;
    const isFallback=song=>isLatinScriptFallback({target:request,song,lyrics:song?.lyricsData});
    const candidate=song=>({target:request,song,lyrics:song?.lyricsData});
    const needsDiscovery=song=>isFallback(song)||needsCompletenessDiscovery(candidate(song));
    let failure;
    const add=song=> {const candidate=this.recordingFromRecord(song,request);if(candidate)records.set(song.id,candidate);};
    const choose=()=>{
      const usable=[...records.values()].filter(song=>hasUsableLyrics(song.lyricsData,{duration:song.duration}));
      const admitted=usable.filter(song=>recordingScore(song,request)>=0),candidates=admitted.map(candidate);
      const complete=admitted.filter((song,index)=>!candidates.some(alternative=>qualifyLyricCompleteness(candidates[index],alternative)!==candidates[index]));
      return findLyricsRecording(complete.length?complete:usable,request);
    };
    const attempt=()=> {
      try { return choose(); }
      catch(error) { if(error.code!=='recording_mismatch') throw error;return null; }
    };
    // Exact lookup uses the full recording signature. A 404 is an ordinary
    // discovery miss; returned metadata still goes through recording validation.
    // Recovered aliases require the search candidate set. A single /get sheet
    // cannot resolve duplicate timelines when the artist-bound search is down.
    if(!context.artistDiscovery && context.album?.trim() && Number.isFinite(context.duration) && context.duration>0) {
      const params={artist_name:queryArtist,track_name:title,album_name:context.album,duration:String(context.duration)};
      try { add(await fetchJSON(`${this.baseURL}/get?${new URLSearchParams(params)}`,context)); }
      catch(error) { if(error.status===429) throw error;if(error.status!==404) failure=error; }
      const exact=attempt();
      if(exact && !needsDiscovery(exact) && (exact.instrumental || usableLineTiming(exact.lyricsData?.lines,Math.min(context.duration,exact.duration)))) return exact;
    }
    const search=async (params,options=context,pages)=>{
      const url=`${this.baseURL}/search?${new URLSearchParams(params)}`;
      // The two credit passes can interpret the same title results differently.
      // Reuse only the raw response inside this one optional lookup.
      const page=pages?.get(url)??fetchJSON(url,options);
      pages?.set(url,page);
      for(const song of await page) add(song);
    };
    try { await search({artist_name:queryArtist,track_name:title}); } catch(error) { if(error.status===429) {const fallback=attempt();if(fallback)return fallback;throw error;}failure=error; }
    const direct=attempt();
    // A plain artist-bound hit can hide a timed copy under the other script.
    // Keep the accepted result as the fallback even if broader discovery fails.
    // Let Spotify's artist-ID/ISRC search try the native credit first. A
    // title-only detour can consume that lookup's deadline (e.g. 愛你).
    const localizes=context.recordingProvider==='spotify'&&(context.creditedArtistIDs||context.isrc);
    const plain=direct&&!needsDiscovery(direct)&&!direct.instrumental&&direct.album&&Number.isFinite(context.duration)
      &&Number.isFinite(direct.duration)&&!usableLineTiming(direct.lyricsData?.lines,Math.min(context.duration,direct.duration));
    const base=searchTitle(title),simple=simplifyRecordingScript(base), variants=/\p{Script=Han}/u.test(base) ? [...new Set([simple,chinese.tify(simple)])]:[base];
    if(plain&&localizes){
      context.deferTimingSearch?.(async (signal,pages)=>{
        await Promise.allSettled(variants.map(track_name=>search({track_name},{...context,signal},pages)));
        const upgrade=preferTimedLyrics(direct,[...records.values()],request);
        return upgrade===direct?null:upgrade;
      });
      return direct;
    }
    if(direct&&!plain&&!needsDiscovery(direct))return direct;
    // LRCLIB's literal title query can hide the same Japanese theme under a
    // full-series OP description. One artist-bound query broadens discovery;
    // every result still validates the complete requested work and recording.
    const themeTitle=direct&&isFallback(direct)?japaneseThemeSearchTitle(searchTitle(title)):null;
    if(themeTitle) {
      try { await search({artist_name:artist,track_name:themeTitle}); }
      catch(error) { if(error.status===429)return attempt();failure=error; }
      const theme=attempt();if(theme&&!needsDiscovery(theme))return theme;
    }
    // Discovery may be broad; acceptance still requires verified recording
    // names and duration. LRCLIB search is script-sensitive.
    const results=await Promise.allSettled(variants.map(track_name=>search({track_name})));
    for(const result of results) if(result.status==='rejected') failure=result.reason;
    if(plain)return preferTimedLyrics(direct,[...records.values()],request);
    const broad=attempt();if(broad&&!needsDiscovery(broad)) return broad;
    // A distinctive soundtrack movement suffix can rescue provider search
    // tokenization/typos. It is discovery only; the full names still validate.
    const parts=base.split(/\s+[-–—]\s+/),suffix=parts.length>1 ? parts.at(-1).trim():'';
    if((suffix.match(/\p{L}/gu) || []).length>=10 && !/\b(live|remaster(?:ed)?|instrumental|karaoke|remix|cover|demo)\b/i.test(suffix)) {
      try { await search({track_name:suffix}); } catch(error) { failure=error; }
    }
    const match=choose();
    if(match) return match;
    if(failure) throw failure;
    return null;
  }
  recordingFromRecord(record,request={}) {
    if(!record||record.id==null)return null;
    const lyricsData=this.lyricsFromRecord(record,request);
    const candidate={id:record.id,title:record.trackName||record.name,artist:record.artistName,album:record.albumName,duration:record.duration,source:'lrclib',instrumental:lyricsData?.instrumental===true,lyricsData,...(request.recordingProvider==='spotify'?{
      ...(record.creditedArtistNames!==undefined?{creditedArtistNames:record.creditedArtistNames}:{}),...(record.isrc?{isrc:record.isrc}:{}),...(typeof record.explicit==='boolean'?{explicit:record.explicit}:{})}:{})};
    // The same guarded duet-credit spelling applies to search and fresh IDs.
    if(request.recordingProvider!=='spotify'&&typeof candidate.artist==='string'&&!sameRecordingNames(candidate,request)&&recordingNames(request).credits.length>1){
      const artist=candidate.artist.normalize('NFKC').replace(/\s+\+\s+/gu,' & ');
      if(artist!==candidate.artist&&sameRecordingNames({...candidate,artist},request))candidate.artist=artist;
    }
    if(request.artistDiscovery){const evidence=buildArtistDiscoveryEvidence(candidate,request,request.artistDiscovery);if(evidence)candidate.artistAliasEvidence=evidence;}
    return candidate;
  }
  async getRecording(id,context={}) {
    if(!/^\d{1,20}$/.test(String(id)))return null;
    // An ID is a routing hint only. Fetch metadata and words together afresh;
    // never consult context.song.lyricsData or retain provider downloads.
    const record=await fetchJSON(`${this.baseURL}/get/${id}`,context);
    if(String(record?.id)!==String(id))throw new RecordingMismatchError('source_id_changed');
    const song=this.recordingFromRecord(record,context);
    return song?{song,lyrics:song.lyricsData}:null;
  }
  lyricsFromRecord(record,request={}) {
    const make=raw=>cleanLyrics({lines:raw ? parseLRC(raw):[],source:'lrclib',songId:record.id,instrumental:record.instrumental===true},{duration:record.duration,title:record.trackName??record.name,artist:record.artistName});
    let rejected=false,selected=null;
    const target={artist:record.artistName,title:record.trackName??record.name,album:record.albumName,duration:record.duration};
    const candidate=lyrics=>({target,song:{id:record.id,...target},lyrics});
    // A credit-only synced field must not hide a usable plain transcription.
    for(const raw of [record.syncedLyrics,record.plainLyrics]) {
      if(!raw) continue;
      if(this.rejectLyrics('lrclib',record.id,parseLRC(raw))) {rejected=true;continue;}
      const lyrics=make(raw);
      if(this.rejectRecordingLyrics(lyrics?.lines??[],request)) {rejected=true;continue;}
      if(lyrics?.lines?.length) {
        if(!selected)selected=lyrics;
        else {
          const current=candidate(selected);
          if(qualifyLyricCompleteness(current,candidate(lyrics))!==current)selected=lyrics;
        }
        if(!needsCompletenessDiscovery(candidate(selected)))return selected;
      }
    }
    return selected??(!rejected && record.instrumental===true ? make(''):null);
  }
  async getLyrics(id,context={}) {
    // Search results belong to the request, never mutable singleton state.
    if(context.song?.lyricsData) return this.rejectRecordingLyrics(context.song.lyricsData.lines??[],context)?null:context.song.lyricsData;
    return this.lyricsFromRecord(await fetchJSON(`${this.baseURL}/get/${id}`,context),context);
  }
  findBestMatch(songs,artist,title) {
    const normalized=songs.map(s=>({...s,title:s.trackName || s.name,artist:s.artistName,album:s.albumName}));
    return findRecording(normalized,{artist,title});
  }
  parseSyncedLyrics(raw) { return parseLRC(raw); }
  parsePlainLyrics(raw) { return parseLRC(raw); }
  parseLyrics(lines) { return lines.filter(x=>x.words?.trim()).map(x=>({text:x.words.trim(),timestamp:x.startTime/1000})); }
}
