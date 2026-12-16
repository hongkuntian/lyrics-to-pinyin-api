import {localizedRecordingMatches} from '../utils/catalog-artist.js';
import {isDeepStrictEqual} from 'node:util';
import {BaseMusicAPI} from './base.js';
import {fetchJSON,withDeadline} from '../utils/fetch-json.js';
import {parseLRC} from '../utils/lrc.js';
import {parseYRC} from '../utils/netease-yrc.js';
import {findRecording,searchTitle,sameSpotifyTitle,recordingNames,recordingScore,routingRecordingScore,normalizeRecordingText,normalizedAlbum,sameRecordingVersions,artistPrefixTitle,RecordingMismatchError} from '../utils/recording-match.js';
import {parseRecordingTitle,newlyMatchedTitles,namesLatinEdition} from '../utils/recording-title.js';
import {canCorroboratePrimary,corroboratedSheet} from '../utils/corroborated-word-timing.js';
import {cleanLyrics} from '../utils/lyric-quality.js';
import {hasCompleteMeasuredVocalTiming} from '../utils/lyric-selection.js';
import {BoundedCache} from '../utils/bounded-cache.js';
import {neteaseTitleEvidence,neteaseDescriptiveTitleMatches} from '../utils/netease-title-evidence.js';
import {simplifyRecordingScript} from '../utils/recording-script.js';
import {isNeteaseMetadataRow} from '../utils/netease-metadata.js';
import {SPOTIFY_ARTIST_LINK_POLICY,ambiguousBilingualProfile,bilingualArtistCandidate,buildBilingualArtistEvidence,hasBilingualArtistRequest,buildArtistAliasEvidence,buildArtistIdentityEvidence,identityEligible,recoveredArtistNames,recoverySearchTitle} from '../utils/artist-alias-recovery.js';
import {reviewedSpotifySourceID,bindReviewedSpotifySource,SPOTIFY_REVIEWED_SOURCE_CAPABILITY} from '../utils/spotify-reviewed-source.js';
const performerIDs=raw=>Array.isArray(raw?.artists)&&raw.artists.length>0&&raw.artists.length<=3
 &&raw.artists.every(p=>/^[1-9]\d{0,19}$/.test(String(p.id)))
 ?JSON.stringify(raw.artists.map(p=>String(p.id)).sort()):null;
// Cross-release timing is optional. Unknown annotations and named editions
// require the complete same release label, not merely matching boolean flags.
const qualifiedRelease=/[()[\]{}【】「」『』]|\b(?:live|remaster(?:ed)?|re[\s-]?record(?:ed|ing)?|recording|remix|mix|version|edition|edit|mono|stereo|instrumental|karaoke|acoustic|unplugged|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|sped|speed|slowed|nightcore|daycore|pitch|dub|reverb|surround|spatial|dolby)\b|版本?|混音|现场|現場|演唱会|演唱會|重制|重製|重录|重錄|再录|再錄|伴奏|纯音乐|純音樂|不插电|不插電|清唱|翻唱|剪辑|剪輯|单声道|單聲道|立体声|立體聲|加速|减速|減速|ライブ|ライヴ|リミックス|バージョン|ヴァージョン|リマスター|モノラル|ステレオ|再録|라이브|리믹스|버전|리마스터|스테레오|모노|재녹음/iu;
const compatibleReleases=(a,b)=>typeof a.album==='string'&&!!a.album.trim()&&typeof b.album==='string'&&!!b.album.trim()
 &&(normalizedAlbum(a.album)===normalizedAlbum(b.album)||![a.album,b.album].some(value=>qualifiedRelease.test(value.normalize('NFKC'))));
// A catalog's numbered packaging suffix is the sole qualifier set aside.
// Unresolved annotations, rendition labels and language editions abstain.
const ordinalEdition=/\s+\((?:1st|2nd|3rd|[4-9]th|1[0-9]th) Edition\)$/iu;
function plainReleaseLabel(value,album) {
 if(typeof value!=='string')return false;
 const label=value.normalize('NFKC').trim(),base=album?label.replace(ordinalEdition,''):label;
 return Boolean(base)&&!qualifiedRelease.test(base)&&!namesLatinEdition(base)
  &&!/(?:\s[-–—:]\s|[（）［］《》〈〉]|国语|國語|粤语|粵語|英语|英語|普通话|普通話|台语|台語|日语|日語|韩语|韓語|翻唱|演奏|对唱|對唱|合唱|独唱|獨唱|变调|變調|重录|重錄)/u.test(base);
}
function corroborationCandidates(best,records,request,origin,ids,established) {
 if(![best,request].every(s=>plainReleaseLabel(s.title,false)&&plainReleaseLabel(s.album,true))
  ||normalizeRecordingText(best.title)!==normalizeRecordingText(request.title)
  ||new Set(origin.artists.map(a=>String(a.id))).size!==origin.artists.length
  ||best.artistAliasEvidence?.policy===SPOTIFY_REVIEWED_SOURCE_CAPABILITY)return [];
 return [...records.values()].filter(({song,raw})=>{
  const delta=Math.abs(Math.round(song.duration*1000)-Math.round(request.duration*1000));
  const conflicting=key=>new Set([raw[key],origin[key],request[key]].filter(v=>v!=null)).size>1;
  return delta>3000&&delta<=8000&&performerIDs(raw)===ids&&raw.originCoverType!==2
   &&(!established(best)||established(song))&&plainReleaseLabel(song.title,false)&&plainReleaseLabel(song.album,true)
   &&normalizeRecordingText(song.title)===normalizeRecordingText(best.title)&&sameRecordingVersions(song,request)&&sameRecordingVersions(song,best)
   &&!conflicting('isrc')&&!conflicting('explicit');
 });
}
const withTitleEvidence=(song,raw,field,request)=>{
  if(request.recordingProvider!=='spotify')return song;
  const evidence=neteaseTitleEvidence(raw,field),candidate={...song,neteaseTitleEvidence:evidence};
  return evidence&&neteaseDescriptiveTitleMatches(candidate,request,normalizeRecordingText)?candidate:song;
};
// NetEase's reserved metadata containers may occur between or after vocals.
// Timestamped JSON and unknown shapes remain exact performed text.
function withoutLRCMetadata(raw='') {
  const rows=raw.replace(/^\uFEFF/,'').split(/\r?\n/),kept=[];let count=0;
  for(const row of rows){
    if(count<32&&isNeteaseMetadataRow(row)){count++;continue;}
    kept.push(row);
  }
  return kept.join('\n');
}
// While a first-page winner is held, the second search's budget (see
// `searchSong`).
const HELD_SEARCH_MS=2500,HELD_SEARCH_MARGIN_MS=250;
// Sheets read for a held row beside its deeper search and handed to the
// caller with the row (`searchSong`), keyed by the returned song.
const handedSheets=new WeakMap();
// Only the exact catalog object returned by this search can spend its unused donor budget.
const corroborationPlans=new WeakMap();
export class NeteaseAPI extends BaseMusicAPI {
  constructor() { super('NeteaseAPI',['zh','yue','en','ja','ko','ru']); this.supportsVocalTiming=true; this.languageAgnosticDiscovery=true; this.baseURL='https://netease-cloud-music-api-gules-mu.vercel.app'; this.artistAliases=new BoundedCache({limit:128,ttlMs:86400000}); }
  supportsLanguage(language) { return typeof language==='string'&&/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language); }
  async searchArtistReleases(name,context) {
    const data=await fetchJSON(`${this.baseURL}/search?limit=30&keywords=${encodeURIComponent(simplifyRecordingScript(name))}`,context);
    if(data.code!==200)return [];
    return (data.result?.songs??[]).filter(row=>row.originCoverType!==2&&row.artists?.length===1)
      .map(row=>({id:String(row.id),title:row.name,album:row.album?.name,duration:row.duration/1000,isrc:row.isrc,
        artist:row.artists[0].name,creditedArtistNames:[row.artists[0].name],creditedArtistIDs:[String(row.artists[0].id)]}));
  }
  async searchSong(artist,title,context={}) {
    context.signal?.throwIfAborted();
    const request={artist,title,...context},records=new Map(),profiles=new Map(),hydrated=new Set();
    if(hasBilingualArtistRequest(request))context={...context,bilingualProfiles:new Map()};
    if(request.recordingProvider==='spotify'&&request.creditedArtistsComplete===false&&request.creditedArtistIDs?.length===1
      &&typeof context.resolveArtistIdentities==='function')context={...context,appRemoteIdentity:{rows:new Map(),read:null}};
    const reviewedID=reviewedSpotifySourceID(request,'netease');
    if(reviewedID)return (await this.getRecording(reviewedID,request)).song;
    // A title that matches only once Spotify's soundtrack descriptions are
    // set aside (the shared title gate) is plausible too. `legacy` is
    // `72b57db`'s test instead: the titles read exactly as `72b57db` read them
    // (`production`: any theme-role bracket, no listed song role, quoting or
    // rendition rule), with `72b57db`'s descriptive-title evidence and no
    // Spotify description match, and the score read without the
    // soundtrack-album medium refusal this change added
    // (`routingRecordingScore`).
    const legacyTitle=value=>normalizeRecordingText(parseRecordingTitle(value??'',{production:true}).title);
    const legacyTitleMatch=song=>legacyTitle(song.title)===legacyTitle(request.title)
      ||context.recordingProvider==='spotify'&&neteaseDescriptiveTitleMatches(song,request,normalizeRecordingText);
    const plausibleMetadata=(song,{legacy=false}={})=>(legacy?legacyTitleMatch(song):recordingNames(song).title===recordingNames(request).title
      ||context.recordingProvider==='spotify'&&(neteaseDescriptiveTitleMatches(song,request,normalizeRecordingText)||sameSpotifyTitle(song.title,request.title)))
      &&Number.isFinite(song.duration)&&Number.isFinite(request.duration)
      &&(legacy?routingRecordingScore:recordingScore)({...song,title,artist,artistAliasEvidence:undefined,
        ...(context.recordingProvider==='spotify'?{creditedArtistNames:request.creditedArtistNames}:{})},request)>=0;
    let lastMismatch;
    // A row whose title matches only once a description this change reads is
    // set aside (`newlyMatchedTitles`) is ranked after `72b57db`'s own rows.
    // A catalog request's titles are also compared as `72b57db`'s catalog
    // equivalence compared them, without a credited solo artist's prefix
    // (`Eason Chan - Synthetic (…)`).
    const catalog=/^\d{1,20}$/.test(request.catalog_id||'');
    const established=song=>!newlyMatchedTitles(song.title,request.title)
      ||catalog&&typeof song.title==='string'&&typeof request.title==='string'
        &&!newlyMatchedTitles(...[song.title,request.title].map(value=>artistPrefixTitle(value,[song.artist,request.artist])));
    const select=async()=> {
      const songs=[...records.values()].map(entry=>entry.song);
      const spotify=context.recordingProvider==='spotify';
      // `72b57db`'s rows decide first: their winner (direct, after their
      // profile reads, or by their own lyric tie-break) stands, as it did
      // there, before the newly matched rows are ranked with them. A tie or
      // refusal among `72b57db`'s rows alone records no mismatch; the whole
      // page's does.
      const filtered=songs.filter(established),narrowed=filtered.length<songs.length,establishedRows=narrowed?filtered:songs;
      const pick=rows=>{
        try { return findRecording(rows,request); }
        catch(error) { if(error.code!=='recording_mismatch') throw error;if(rows===songs)lastMismatch=error;return null; }
      };
      // Metadata ties are the only reason to fetch lyrics during discovery.
      // Never arbitrarily truncate a larger tie and call the subset verified.
      // The three-sheet budget belongs to the rows ranked (`rows`, over both
      // pages): sheets read for a newly matched tie outside them do not spend
      // the reads `72b57db`'s rows had there.
      const breakTie=async rows=>{
        const ranked=rows.map(song=>({song,score:recordingScore(song,request)})).filter(item=>item.score>=0).sort((a,b)=>b.score-a.score);
        const tied=ranked.filter(item=>Math.abs(item.score-ranked[0]?.score)<1e-9).map(item=>item.song);
        const spent=rows.filter(song=>hydrated.has(song.id)).length;
        if(!(tied.length>1 && tied.length<=3 && spent+tied.filter(song=>!hydrated.has(song.id)).length<=3))return null;
        await Promise.all(tied.map(async song=>{
          if(hydrated.has(song.id)) return;
          hydrated.add(song.id);
          song.lyricsData=await (song===held&&heldSheet?heldSheet.read:this.getLyrics(song.id,{...context,song}));
        }));
        return pick(rows);
      };
      // `eligible` limits every part of the test to its rows: under
      // `legacyTitleMatch` it is `72b57db`'s own test, which neither a newly
      // matched row's identity evidence nor its direct credit settles.
      const unresolvedRecovery=(eligible=()=>true)=>songs.some(song=>eligible(song)&&song.artistAliasEvidence)
        &&!songs.some(song=>eligible(song)&&!song.artistAliasEvidence&&recordingScore(song,request)>=0)
        &&[...records.values()].some(({song,raw})=>eligible(song)&&plausibleMetadata(song)&&raw.artists?.some(p=>
          !recordingNames(request).credits.includes(normalizeRecordingText(p.name))&&!profiles.has(String(p.id))));
      // An unexamined row plausible under `72b57db` withholds a winner as
      // before. When only rows plausible through a description this change
      // reads stay unexamined, a winner among the rows `72b57db` found
      // plausible (`legacyTitleMatch`) stands, as it did there; any other
      // winner, an established row that only the Spotify title gate admits
      // included, is withheld. `stands` applies that rule wherever a winner is
      // returned, on every page.
      const stands=song=>song&&(legacyTitleMatch(song)||!unresolvedRecovery())?song:null;
      // Where the winner among every established row does not stand, the
      // winner among `72b57db`'s own rows does, directly or by their own lyric
      // tie-break.
      const unresolved=async()=>{
        if(unresolvedRecovery(legacyTitleMatch))return {ambiguous:true};
        if(!unresolvedRecovery())return null;
        const legacy=songs.filter(legacyTitleMatch);
        const song=stands(pick(establishedRows))||pick(legacy)||await breakTie(legacy);
        return song?{song}:{ambiguous:true};
      };
      // Before this page's profile reads, only `72b57db`'s own test withholds:
      // a newly matched row read on an earlier page does not stop this page's
      // reads, which may settle it.
      if(unresolvedRecovery(legacyTitleMatch)){lastMismatch=new RecordingMismatchError('duplicate_candidates');return null;}
      const described=spotify?songs.filter(song=>neteaseDescriptiveTitleMatches(song,request,normalizeRecordingText)
        &&Number.isFinite(song.duration)&&Number.isFinite(request.duration)
        &&recordingScore({...song,title,artist,creditedArtistNames:request.creditedArtistNames},request)>=0):[];
      // Do not turn an arbitrary verified prefix into a unique winner. Resolve
      // every eligible descriptor candidate before the first ranking decision.
      if(described.length>3){lastMismatch=new RecordingMismatchError('duplicate_candidates');return null;}
      for(const song of described)await this.resolveArtistAliases(song,records.get(song.id).raw.artists||[],request,context,profiles);
      let won=stands(pick(establishedRows));if(won)return won;
      const expected=recordingNames(request);
      // Resolve authoritative artist aliases only for plausible recordings.
      // The profile promises are shared between the shallow and deeper pages.
      // Rows plausible under `72b57db`'s title policy come first, so a row
      // plausible only through a description this change reads never takes a
      // profile read that row would have had.
      const plausible=songs.filter(song=>(recordingNames(song).title===expected.title||(spotify&&(neteaseDescriptiveTitleMatches(song,request,normalizeRecordingText)||sameSpotifyTitle(song.title,request.title)))) && Number.isFinite(song.duration) && Number.isFinite(request.duration)
        && recordingScore({...song,title,artist,...(spotify?{creditedArtistNames:request.creditedArtistNames}:{})},request)>=0)
        .sort((a,b)=>legacyTitleMatch(b)-legacyTitleMatch(a)).slice(0,3);
      const examined=new Set();
      const readProfiles=async rows=>{
        for(const song of rows) {
          examined.add(song);
          await this.resolveArtistAliases(song,records.get(song.id).raw.artists||[],request,context,profiles);
        }
        // One verified performer profile also applies to other search rows for
        // that exact ID. The three-profile budget must not strand an exact album
        // or a measured release merely because it appears later in the page.
        for(const {song,raw} of records.values()) {
          if(plausible.includes(song)||examined.has(song)||!performerIDs(raw)||!raw.artists.every(p=>profiles.has(String(p.id))))continue;
          examined.add(song);
          await this.resolveArtistAliases(song,raw.artists,request,context,profiles);
        }
      };
      // `72b57db`'s rows are read first. Where they settle, their winner or
      // their own lyric tie-break stands before any other row takes a profile
      // read; a newly matched winner may then stand as a direct winner did
      // there, before the other new rows are read.
      await readProfiles(plausible.filter(legacyTitleMatch));
      if(narrowed||plausible.some(song=>!legacyTitleMatch(song))) {
        if(!unresolvedRecovery(legacyTitleMatch)) {
          won=stands(pick(establishedRows))||narrowed&&(stands(await breakTie(establishedRows))||!unresolvedRecovery()&&pick(songs));
          if(won)return won;
        }
        await readProfiles(plausible.filter(song=>!legacyTitleMatch(song)));
      }
      // A profile budget is not proof that an unexamined plausible artist
      // cannot match. Do not turn the verified prefix into a fuzzy winner.
      const settled=await unresolved();
      if(settled?.ambiguous){lastMismatch=new RecordingMismatchError('duplicate_candidates');return null;}
      if(settled)return settled.song;
      return pick(songs)||await breakTie(songs);
    };
    // A first-page winner whose title only a description this change reads
    // matches (not `established`) waits for the second query, which `72b57db`
    // made there because nothing on the first page matched it. The deeper page
    // then decides over both pages' rows, as `72b57db`'s did: its winner
    // stands and its withholding withholds. The first-page winner stands only
    // when that page's search fails or stalls, or when the deeper page names
    // no winner and withholds nothing. While a winner is held, the second
    // search gets at most `HELD_SEARCH_MS` and ends `HELD_SEARCH_MARGIN_MS`
    // before the provider's search deadline, so a stalled search leaves time
    // to return it. The held row's sheet is read beside that search
    // (`heldSheet`): it is the read the caller makes next, so a held row
    // returned after a cutoff or a failed search comes with its sheet instead
    // of spending the provider deadline on it afterwards. A lyric tie-break
    // that ranks the held row shares that read, and it is cancelled when
    // another row, or nothing, is returned.
    let held=null,heldSheet=null,handed=false;
    const readHeld=song=>{
      // `end` ends a read still running, for the search's cancellation or the
      // deadline of a read nobody adopted; the caller then reads the sheet
      // itself. A read that has already settled keeps its result or failure.
      const controller=new AbortController();
      let grace,settled=false,ended=false;
      const end=reason=>{if(!settled){ended=true;controller.abort(reason);}},relay=()=>end(context.signal.reason);
      context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
      const sheet={id:song.id,data:null,cancel:()=>controller.abort()};
      sheet.read=this.getLyrics(song.id,{...context,signal:controller.signal,song});
      sheet.read.then(data=>{sheet.data=data;},()=>{}).finally(()=>{settled=true;clearTimeout(grace);context.signal?.removeEventListener('abort',relay);});
      // Handed to the caller with the held row: its `getLyrics` adopts the
      // read under its own signal, as the one read it would have made. A read
      // nobody adopts ends at the provider deadline, or 2.5 s after the search
      // returns without one (`arm`, once the optional reads have stopped
      // waiting for it).
      sheet.handOver=()=>handedSheets.set(song,sheet);
      sheet.arm=()=>{
        if(settled||!handedSheets.has(song))return;
        grace=setTimeout(end,Number.isFinite(context.providerDeadlineAtMS)?Math.max(0,context.providerDeadlineAtMS-Date.now()):HELD_SEARCH_MS);
        grace.unref?.();
      };
      sheet.adopt=async signal=>{
        clearTimeout(grace);
        context.signal?.removeEventListener('abort',relay);
        const handoff=()=>controller.abort(signal.reason);
        signal?.addEventListener('abort',handoff,{once:true});if(signal?.aborted)handoff();
        // The read's sheet (or its absence) and its failure are the caller's,
        // as its own read's would be. The caller's cancellation throws; a read
        // `end` ended before the caller adopted it is read again (null).
        try { const data=await sheet.read; signal?.throwIfAborted(); return {data}; }
        catch(error) { signal?.throwIfAborted(); if(ended)return null; throw error; }
        finally { signal?.removeEventListener('abort',handoff); }
      };
      sheet.release=()=>{clearTimeout(grace);handedSheets.delete(song);};
      return sheet;
    };
    // The held row comes back at once: with its sheet when that read has
    // finished with one, otherwise with the read handed over to the caller, so
    // a slow sheet is neither waited for here nor read twice.
    const keep=(discoveryInterrupted=false)=>{
      context.signal?.throwIfAborted();
      if(discoveryInterrupted&&context.corroboratedWordTiming===true&&request.recordingProvider==='spotify')
        held.corroborationCheck='inconclusive';
      if(heldSheet.data)held.lyricsData??=heldSheet.data;
      else{handed=true;heldSheet.handOver();}
      return held;
    };
    // The optional reads for a measured edition among the held row's
    // duplicates need its own sheet in hand: a sheet, or NetEase's explicit
    // absence (`nolyric`), whose empty baseline they may recover from as for
    // any winner. They wait for it until `HELD_SEARCH_MARGIN_MS` before the
    // provider deadline; a read still running then, or one that failed, stays
    // with the caller and the row is returned as it stands.
    const ready=async()=>{
      if(held.lyricsData)return true;
      let timer;
      const limit=Number.isFinite(context.providerDeadlineAtMS)
        ?[new Promise(resolve=>{timer=setTimeout(resolve,Math.max(0,context.providerDeadlineAtMS-HELD_SEARCH_MARGIN_MS-Date.now()),null);})]:[];
      const settled=await Promise.race([heldSheet.read.then(data=>({data}),()=>null),...limit]).finally(()=>clearTimeout(timer));
      context.signal?.throwIfAborted();
      if(!settled)return false;
      held.lyricsData??=settled.data;
      if(settled.data)heldSheet.release();
      return true;
    };
    // Profile lookup can rewrite the search credit to the Spotify alias.
    // Nominate a separate snapshot with the provider's actual performers,
    // just as the fresh song detail will report them.
    const nominate=()=>context.onAlternateReleases?.([...records.values()]
      .filter(({raw})=>raw.originCoverType!==2).map(({song,raw})=>({...song,creditedArtistNames:raw.artists?.map(p=>p.name)})));
    const finish=row=>this.measuredRelease(row,records,request,context,established,ready);
    try {
      for(const limit of [30,100]) {
        // The second query is 72b57db's: a shallow row whose title matches only
        // through a description this change reads (a Spotify dash description,
        // a listed song role) does not withhold the title-only page.
        const recoveryTitle=limit===100&&recoverySearchTitle(request)&&![...records.values()].some(({song})=>plausibleMetadata(song,{legacy:true}));
        const query=recoveryTitle?searchTitle(title):`${context.artistSearchNames?.join(' & ')??artist} ${searchTitle(title)}`;
        let data;
        const url=`${this.baseURL}/search?limit=${limit}&keywords=${encodeURIComponent(simplifyRecordingScript(query))}`;
        if(!held) {
          data=await fetchJSON(url,context);
          if(data.code!==200) throw new Error('NetEase search unavailable');
        } else {
          const until=Math.min(Date.now()+HELD_SEARCH_MS,Number.isFinite(context.providerDeadlineAtMS)?context.providerDeadlineAtMS-HELD_SEARCH_MARGIN_MS:Infinity);
          // No time is left for the search: it does not start, and the held row
          // is returned as it stands.
          if(until<=Date.now())return keep(true);
          const cutoff=new AbortController(),relay=()=>cutoff.abort(context.signal.reason);
          context.signal?.addEventListener('abort',relay,{once:true});
          let timer,lapsed=false;
          try {
            const expired=new Promise(resolve=>{timer=setTimeout(()=>{lapsed=true;cutoff.abort();resolve(null);},Math.max(0,until-Date.now()));});
            data=await Promise.race([fetchJSON(url,{...context,signal:cutoff.signal}),expired]);
            if(data&&data.code!==200) data=null;
          } catch(error) {
            if(context.signal?.aborted)throw error;
            data=null;
          } finally { clearTimeout(timer);context.signal?.removeEventListener('abort',relay); }
          context.signal?.throwIfAborted();
          // A search the budget cut off leaves no time for `measuredRelease`'s
          // optional sheet reads: the held row is returned as it stands. After
          // a failed search they keep their own bound (the provider deadline).
          if(!data) return lapsed?keep(true):await finish(keep(true));
        }
        for(const raw of data.result?.songs || []) if(!records.has(raw.id)) {
          const song={id:raw.id,title:raw.name,artist:raw.artists?.map(x=>x.name).join(' & ') || '',album:raw.album?.name,duration:raw.duration ? raw.duration/1000:null,source:'netease',...(typeof raw.explicit==='boolean'?{explicit:raw.explicit}:{}),...(context.recordingProvider==='spotify'?{creditedArtistNames:raw.artists?.map(x=>x.name),creditedArtistIDs:raw.artists?.map(x=>String(x.id)),...(raw.isrc?{isrc:raw.isrc}:{})}:{})};
          records.set(raw.id,{raw,song:withTitleEvidence({...song,...(recoveryTitle?{searchRecovery:'title_only_fallback'}:{})},raw,'alias',request)});
        }
        const earlier=lastMismatch;lastMismatch=undefined;
        const song=await select();
        if(song&&(established(song)||limit===100)) {
          nominate();
          return song===held?await finish(keep()):await this.measuredRelease(song,records,request,context,established);
        }
        if(limit===30){held=song;if(song)heldSheet=readHeld(song);}
        else if(held&&!lastMismatch) return await finish(keep());
        lastMismatch??=earlier;
        if(context.signal?.aborted) throw Object.assign(new Error('Lookup cancelled'),{name:'AbortError'});
      }
    } finally {
      if(!handed)heldSheet?.cancel();
      else heldSheet.arm();
    }
    if(context.bilingualProfiles) {
      const candidate=await this.bilingualRecording([...records.values()].map(row=>row.song),request,context);
      if(candidate)return this.measuredRelease(candidate,records,request,context,established);
    }
    // Ordinary selection's vetoes stand. A tie it withheld, a row it admits but
    // did not choose (as `bilingualRecording` refuses), or a plausible row whose
    // performer profile it could have read but has no usable answer for (never
    // read, or the read failed) leaves the identity unused. Only profiles
    // `resolveArtistAliases` reads count (at most three performers, numeric
    // IDs), for performers its structured credit comparison does not match.
    const fallback=context.appRemoteIdentity?.rows.size>0,credits=(request.creditedArtistNames??[]).map(normalizeRecordingText);
    const withheldTie=()=>lastMismatch?.reason==='duplicate_candidates';
    const ordinaryAdmitted=()=>[...records.values()].some(({song})=>recordingScore(song,request)>=0);
    const unknownProfile=async(sameAlbumOnly=false)=>(await Promise.all([...records.values()].flatMap(({song,raw})=>
      plausibleMetadata(song)&&(!sameAlbumOnly||normalizedAlbum(song.album)===normalizedAlbum(request.album))
       &&Array.isArray(raw.artists)&&raw.artists.length<=3?raw.artists:[])
      .filter(p=>/^\d{1,20}$/.test(String(p?.id))&&!credits.includes(normalizeRecordingText(p.name??'')))
      .map(async p=>!profiles.has(String(p.id))||!(await profiles.get(String(p.id)))?.length))).some(Boolean);
    // An unread profile on a different album cannot compete with the
    // independently identified recording. Same-release uncertainty stands.
    const uncertain=fallback&&await unknownProfile();
    const vetoed=fallback&&(withheldTie()||ordinaryAdmitted()||uncertain&&(!context.localizedCredit||await unknownProfile(true)));
    const identified=fallback&&!vetoed&&await this.appRemoteIdentityRecording(request,context);
    if(identified&&(!uncertain||localizedRecordingMatches(context.localizedCredit,identified,request))) {
      nominate();
      return this.measuredRelease(identified,records,request,context,established);
    }
    if(context.onAlternateReleases&&!vetoed&&!withheldTie()&&!ordinaryAdmitted())nominate();
    if(lastMismatch) throw lastMismatch;
    return null;
  }

  // An App Remote credit names one artist, so another performer the track
  // credits may be missing from it. Only once both searches admit no row in
  // the ordinary way can the observed artist ID's verified identity admit a
  // sole performer whose fresh profile corroborates it, under the
  // complete-credit identity rule (same album, every recording gate). Ties
  // fail. The wait ends before the provider deadline; an exact-ID read
  // (`getRecording`) never takes this path.
  async appRemoteIdentityRecording(request,context) {
    const fallback=context.appRemoteIdentity;
    if(!fallback?.rows.size||!fallback.read)return null;
    const remaining=Number.isFinite(context.providerDeadlineAtMS)?context.providerDeadlineAtMS-HELD_SEARCH_MARGIN_MS-Date.now():Infinity;
    if(remaining<=0)return null;
    let timer;
    const identities=await Promise.race([fallback.read,...(Number.isFinite(remaining)?[new Promise(resolve=>{timer=setTimeout(resolve,remaining,null);})]:[])])
      .finally(()=>clearTimeout(timer));
    context.signal?.throwIfAborted();
    if(!Array.isArray(identities)||!identities.length)return null;
    // The evidence stays on the search rows, so `measuredRelease` sees every
    // admitted edition of the winner.
    const admitted=[...fallback.rows].flatMap(([song,{performers,profiles}])=>{
      const evidence=buildArtistIdentityEvidence(song,performers,request,profiles,identities);
      if(evidence)song.artistAliasEvidence=evidence;
      return evidence?[song]:[];
    });
    try { return admitted.length?findRecording(admitted,request):null; }
    catch(error) { if(error.code!=='recording_mismatch')throw error;return null; }
  }

  async bilingualRecording(songs,request,context) {
    if(songs.some(song=>recordingScore(song,request)>=0))return null;
    const eligible=songs.filter(song=>bilingualArtistCandidate(song,request));
    if(!eligible.length||eligible.some(song=>song.creditedArtistIDs?.length!==1||!/^[1-9]\d{0,19}$/.test(song.creditedArtistIDs[0])))return null;
    const ids=[...new Set(eligible.map(song=>song.creditedArtistIDs[0]))].sort();
    // Every otherwise eligible performer competes before ranking any release.
    // Existing reads outside this candidate set count against the same budget.
    if(new Set([...ids,...context.bilingualProfiles.keys()]).size>3)return null;
    const profiles=await Promise.all(ids.map(id=>this.readArtistProfile(id,context)));
    context.signal?.throwIfAborted();
    if(profiles.some(profile=>!profile?.bilingualComplete))return null;
    const candidates=[];
    for(const song of eligible) {
      const profile=profiles[ids.indexOf(song.creditedArtistIDs[0])];
      if(profile.name!==song.creditedArtistNames[0]||ambiguousBilingualProfile(profile,request))return null;
      const proof=buildBilingualArtistEvidence(song,request,profile,ids);
      if(proof)candidates.push({...song,artistAliasEvidence:proof});
    }
    if(!candidates.length||new Set(candidates.map(song=>song.creditedArtistIDs[0])).size!==1)return null;
    return findRecording(candidates,request);
  }

  async measuredRelease(best,records,request,context,established=()=>true,sheet) {
    const origin=records.get(best.id)?.raw,ids=performerIDs(origin);
    const ordinaryCompatible=compatibleReleases(best,request);
    const corroborationEnabled=context.corroboratedWordTiming===true&&request.recordingProvider==='spotify';
    if(!ids||origin.originCoverType===2||(!ordinaryCompatible&&!corroborationEnabled)
      ||!Number.isFinite(request.duration)||Math.abs(best.duration-request.duration)>0.5)return best;
    // A row `72b57db` matched keeps `72b57db`'s family: rows matched only
    // through a description this change reads are not its editions.
    const family=!ordinaryCompatible?[]:[...records.values()].filter(({song,raw})=>performerIDs(raw)===ids
      &&(!established(best)||established(song))
      &&raw.originCoverType!==2
      &&Number.isFinite(song.duration)&&Math.abs(song.duration-best.duration)<=0.5&&Math.abs(song.duration-request.duration)<=0.5
      &&recordingScore(song,request)>=0&&sameRecordingVersions(song,best)&&sameRecordingVersions(song,request)
      &&compatibleReleases(song,best)&&compatibleReleases(song,request)
      &&!(raw.isrc&&origin.isrc&&raw.isrc!==origin.isrc)
      &&!(typeof raw.explicit==='boolean'&&typeof origin.explicit==='boolean'&&raw.explicit!==origin.explicit));
    // Recording selection above must already be unambiguous. These are
    // optional source editions for that anchor, not a new uniqueness test.
    // Keep discovery and lyric acquisition bounded independently.
    const corridor=corroborationEnabled
      ?corroborationCandidates(best,records,request,origin,ids,established):[];
    const ordinaryFamily=family.length>=2&&family.length<=16?family:[];
    const deferCorridor=(companions=0,cutoff=null)=>{
      if(corridor.length&&best.corroborationCheck!=='inconclusive')corroborationPlans.set(best,{corridor,request,remainingReads:3-companions,cutoff});
      return best;
    };
    // Cross-release metadata alone must never make discovery acquire the
    // primary. The caller owns that read in its independent lyric stage.
    if(!ordinaryFamily.length)return deferCorridor();
    // A held row's sheet comes from its own read (`sheet`, bounded by the
    // provider deadline); when that read has not ended with a sheet or an
    // explicit absence, the row is returned as it stands.
    if(sheet&&!await sheet()) {
      if(corridor.length)best.corroborationCheck='inconclusive';
      return best;
    }
    if(!sheet)best.lyricsData??=await this.getLyrics(best.id,{...context,song:best});
    const cleaned=song=>cleanLyrics(song.lyricsData,{duration:song.duration,title:song.title,artist:song.artist,artists:song.creditedArtistNames});
    const baseline=cleaned(best);
    if(baseline?.partial||baseline?.instrumental||hasCompleteMeasuredVocalTiming({song:best,lyrics:baseline}))return best;
    const text=lyrics=>normalizeRecordingText(lyrics.lines.map(l=>l.text).join(''));
    const expected=baseline?.lines.length?text(baseline):null;
    // An empty duplicate cannot supply a transcription fingerprint. Recover
    // only within the exact normalized catalog album in that case; the source
    // must still independently pass every recording and measured-cue check.
    const eligible=ordinaryFamily.filter(({song})=>song!==best&&(expected
      ||normalizedAlbum(song.album)===normalizedAlbum(best.album)&&normalizedAlbum(song.album)===normalizedAlbum(request.album)));
    if(!eligible.length)return deferCorridor();
    // Optional acquisition owns a fixed sub-budget inside the caller's
    // provider deadline: at most 1.5 s, ending `HELD_SEARCH_MARGIN_MS` before
    // it when the request sets one. Failure keeps the readable primary.
    const optionalMs=Math.min(1500,Number.isFinite(context.providerDeadlineAtMS)?context.providerDeadlineAtMS-HELD_SEARCH_MARGIN_MS-Date.now():Infinity);
    const inconclusive=()=>corridor.length?{...best,corroborationCheck:'inconclusive'}:best;
    if(optionalMs<=0)return inconclusive();
    const started=performance.now();
    const companions=eligible.sort((a,b)=>recordingScore(b.song,request)-recordingScore(a.song,request)
      ||String(a.song.id).localeCompare(String(b.song.id),'en',{numeric:true})).slice(0,3);
    try {
      const selected=await withDeadline(async signal=>{
        const controller=new AbortController(),relay=()=>controller.abort();
        signal.addEventListener('abort',relay,{once:true});if(signal.aborted)relay();
        try {
          // Every companion independently matches the established anchor.
          // A slow or absent peer cannot erase a complete measured edition.
          return await Promise.any(companions.map(async({song})=>{
            controller.signal.throwIfAborted();
            const raw=song.lyricsData??await this.getLyrics(song.id,{...context,signal:controller.signal,song});
            controller.signal.throwIfAborted();song.lyricsData=raw;
            const lyrics=cleaned(song);
            if(!lyrics||lyrics.partial||lyrics.instrumental||expected&&text(lyrics)!==expected
              ||!hasCompleteMeasuredVocalTiming({song,lyrics}))throw Object.assign(new Error('No complete measured edition'),{code:'ineligible_edition'});
            return song;
          }));
        }finally{signal.removeEventListener('abort',relay);controller.abort();}
      },optionalMs,context.signal);
      // Two sheets for this established recording can contain different
      // measured annotations, just as its LRC and YRC can. Adopt the first
      // complete verified edition; never combine or shift their cues.
      return selected;
    }catch(error) {
      context.signal?.throwIfAborted();
      if(!corridor.length)return best;
      if(!Array.isArray(error.errors)||error.errors.some(e=>e?.code!=='ineligible_edition'))return inconclusive();
    }
    return deferCorridor(companions.length,started+1500);
  }

  hasCorroborationPlan(song) { return corroborationPlans.has(song); }

  async corroborateLyrics(best,raw,context={}) {
    const plan=corroborationPlans.get(best);
    if(!plan)return null;
    corroborationPlans.delete(best);
    const {corridor,request,remainingReads}=plan;
    const baseline=cleanLyrics(raw,{duration:best.duration,title:best.title,artist:best.artist,artists:best.creditedArtistNames});
    if(baseline?.partial||baseline?.instrumental||hasCompleteMeasuredVocalTiming({song:best,lyrics:baseline}))return null;
    const decisive={lyrics:raw,check:'decisive'},inconclusive={lyrics:raw,check:'inconclusive'};
    if(corridor.length>3||!canCorroboratePrimary(baseline,best,request))return decisive;
    const optionalMS=Math.min(plan.cutoff===null?1500:plan.cutoff-performance.now(),Number.isFinite(context.providerDeadlineAtMS)
      ?context.providerDeadlineAtMS-Date.now()-HELD_SEARCH_MARGIN_MS:Infinity);
    if(corridor.length>remainingReads||optionalMS<=0)return inconclusive;
    const cutoff=performance.now()+optionalMS;
    try {
      const checked=await withDeadline(signal=>Promise.allSettled(corridor.map(async({song})=>{
        const sheet=await this.getLyrics(song.id,{...context,signal,song,corroboratedDonor:true});
        signal.throwIfAborted();
        const lyrics=cleanLyrics(sheet,{duration:song.duration,title:song.title,artist:song.artist,artists:song.creditedArtistNames});
        const supplement=corroboratedSheet({best:{...best,lyricsData:raw},baseline,donor:song,lyrics,request});
        return supplement?{id:song.id,supplement}:null;
      })),optionalMS,context.signal);
      if(cutoff<=performance.now()||checked.some(result=>result.status==='rejected'))return inconclusive;
      const passing=checked.map(result=>result.value).filter(Boolean).sort((a,b)=>String(a.id).localeCompare(String(b.id),'en',{numeric:true}));
      if(!passing.length||passing.some(p=>p.supplement.timingSource.corroboration.timelineRevision!==passing[0].supplement.timingSource.corroboration.timelineRevision))return decisive;
      return {lyrics:passing[0].supplement,check:'decisive'};
    }catch(error) {
      context.signal?.throwIfAborted();
      return inconclusive;
    }
  }
  async resolveArtistAliases(song,performers,request,context,profiles=new Map()) {
    const spotify=context.recordingProvider==='spotify',expected=recordingNames(request);
    const expectedCredits=spotify?(request.creditedArtistNames??[]).map(normalizeRecordingText).sort():expected.credits;
    const incomplete=spotify&&request.creditedArtistsComplete===false;
    if(!performers.length || performers.length>3 || (incomplete?performers.length<expectedCredits.length:performers.length!==expectedCredits.length))return;
    // Search already supplied a plausible recording with different credit
    // labels. Resolve its catalog identity while the provider profile loads;
    // neither result can authorize lyrics without the ordinary admission rules.
    // An incomplete App Remote credit is matched by provider profile names
    // here; its ID can only admit a row afterwards (`appRemoteIdentityRecording`).
    const identity=spotify&&!incomplete&&request.creditedArtistIDs&&typeof context.resolveArtistIdentities==='function'
      &&performers.some(p=>!expectedCredits.includes(normalizeRecordingText(p.name)))
      ?context.resolveArtistIdentities({signal:context.signal}).catch(()=>[]):null;
    const choices=await Promise.all(performers.map(async performer=>{
      const direct=[performer.name].filter(name=>expectedCredits.includes(normalizeRecordingText(name)));
      if(direct.length)return direct;
      if(!/^\d{1,20}$/.test(String(performer.id)))return [];
      const id=String(performer.id);
      if(!profiles.has(id))profiles.set(id,this.namesForArtist(id,context));
      const names=await profiles.get(id),matching=names.filter(name=>expectedCredits.includes(normalizeRecordingText(name)));
      return matching;
    }));
    if(incomplete) {
      // App Remote's whole observed name must identify exactly one provider
      // performer. Keep every other structured source credit; never invent a
      // missing Spotify contributor or relabel this as complete catalog data.
      const matched=request.creditedArtistNames.map(name=>choices.flatMap((names,index)=>
        names.some(value=>normalizeRecordingText(value)===normalizeRecordingText(name))?[index]:[]));
      if(matched.every(indices=>indices.length===1)&&new Set(matched.flat()).size===matched.length) {
        const aliases=performers.map(p=>p.name);
        matched.forEach(([index],at)=>{aliases[index]=request.creditedArtistNames[at];});
        song.creditedArtistNames=aliases;
        if(recordingScore(song,request)>=0)context.onVerifiedArtistCredits?.({
          names:matched.map(([index])=>performers[index].name),aliases:[...request.creditedArtistNames]});
        return;
      }
      // No profile name matches the observed one. A sole performer becomes a
      // last-resort contender for the observed artist ID's identity
      // (`appRemoteIdentityRecording`); its read starts now, beside the search.
      const fallback=context.appRemoteIdentity;
      if(fallback&&performers.length===1&&!matched.some(indices=>indices.length)&&identityEligible(song,request)) {
        const id=String(performers[0].id);
        fallback.rows.set(song,{performers,profiles:new Map([[id,profiles.has(id)?await profiles.get(id):[performers[0].name]]])});
        fallback.read??=context.resolveArtistIdentities({signal:context.signal}).catch(()=>[]);
      }
      return;
    }
    const aliases=choices.map(matching=>new Set(matching.map(normalizeRecordingText)).size===1?matching[0]:null);
    if(aliases.every(Boolean)&&JSON.stringify(aliases.map(normalizeRecordingText).sort())===JSON.stringify(expectedCredits)) {
      if(spotify) {
        song.creditedArtistNames=aliases;
        if(recordingScore(song,request)>=0&&performers.every(p=>/^\d{1,20}$/.test(String(p.id))&&typeof p.name==='string'&&p.name.trim()))
          context.onVerifiedArtistCredits?.({names:performers.map(p=>p.name),aliases:[...aliases]});
      } else song.artist=aliases.join(' & ');
    } else if(spotify) {
      const verifiedProfiles=new Map(await Promise.all(performers.map(async p=>[String(p.id),
        profiles.has(String(p.id))?await profiles.get(String(p.id)):[p.name]])));
      let evidence=buildArtistAliasEvidence(song,performers,request,verifiedProfiles);
      if(!evidence&&request.creditedArtistIDs&&typeof context.resolveArtistIdentities==='function') {
        const identities=await (identity??context.resolveArtistIdentities({signal:context.signal}));
        context.signal?.throwIfAborted();
        evidence=buildArtistIdentityEvidence(song,performers,request,verifiedProfiles,identities);
      }
      if(evidence) {
        song.artistAliasEvidence=evidence;
        // A reviewed artist link requires each provider's own performer IDs.
        if(evidence.policy!==SPOTIFY_ARTIST_LINK_POLICY&&recordingScore(song,request)>=0)
          context.onVerifiedArtistCredits?.({names:performers.map(p=>p.name),aliases:recoveredArtistNames(song,request)});
      }
    }
  }
  async getRecording(id,context={}) {
    if(!/^[1-9]\d{0,19}$/.test(String(id)))return null;
    context.signal?.throwIfAborted();
    const data=await fetchJSON(`${this.baseURL}/song/detail?ids=${id}`,context);
    // A cached ID routes a fresh lookup only. Do not substitute a relink or
    // reuse old labels/words when the provider no longer returns that record.
    if(data?.code!==200||!Array.isArray(data.songs)||data.songs.length!==1||String(data.songs[0]?.id)!==String(id))
      throw Object.assign(new Error('NetEase source ID changed'),{code:'recording_mismatch'});
    const raw=data.songs[0],performers=raw.ar;
    // Search can omit a cover marker that is present on the fresh release.
    if(context.excludeCovers&&raw.originCoverType===2)throw new RecordingMismatchError('version_conflict');
    if(!Array.isArray(performers)||!performers.length||performers.some(p=>!p||!/^\d{1,20}$/.test(String(p.id))||typeof p.name!=='string'||!p.name.trim())
      ||typeof raw.name!=='string'||!raw.name.trim()||!Number.isFinite(raw.dt)||raw.dt<=0)
      throw Object.assign(new Error('Invalid NetEase source metadata'),{code:'recording_mismatch'});
    let song=withTitleEvidence({id:raw.id,title:raw.name,artist:performers.map(p=>p.name).join(' & '),album:raw.al?.name,duration:raw.dt/1000,source:'netease',...(typeof raw.explicit==='boolean'?{explicit:raw.explicit}:{}),
      ...(context.recordingProvider==='spotify'?{creditedArtistNames:performers.map(p=>p.name),creditedArtistIDs:performers.map(p=>String(p.id)),...(raw.isrc?{isrc:raw.isrc}:{})}:{})},raw,'alia',context);
    song=bindReviewedSpotifySource(song,{albumID:raw.al?.id},context);
    if(context.bilingualArtistProof) {
      const expected=context.bilingualArtistProof;
      // A single exact-ID read cannot re-establish the exclusion of another
      // eligible performer. Let ordinary discovery examine that page again.
      if(expected.verifiedPerformerIDs?.length!==1)throw new RecordingMismatchError('contributor_conflict');
      context={...context,bilingualProfiles:new Map()};
      const profile=performers.length===1?await this.readArtistProfile(String(performers[0].id),context):null;
      context.signal?.throwIfAborted();
      const proof=buildBilingualArtistEvidence(song,context,profile,expected.verifiedPerformerIDs);
      if(!profile?.bilingualComplete||!proof||!isDeepStrictEqual(proof,expected))throw new RecordingMismatchError('contributor_conflict');
      song.artistAliasEvidence=proof;
    } else if(recordingScore(song,context)<0)await this.resolveArtistAliases(song,performers,context,context);
    findRecording([song],context);
    context.signal?.throwIfAborted();
    const lyrics=await this.getLyrics(id,{...context,song});
    song.lyricsData=lyrics;
    return {song,lyrics};
  }
  async readArtistProfile(id,context) {
    const memo=context.bilingualProfiles;
    if(memo?.has(id))return memo.get(id);
    if(memo?.size>=3)return null;
    const read=(async()=>{
      try {
        const data=await fetchJSON(`${this.baseURL}/artist/detail?id=${id}`,context),artist=data.data?.artist;
        if(data.code!==200||String(artist?.id)!==id)return null;
        const labels=key=>Array.isArray(artist[key])?artist[key]:[];
        const ordinary=[artist.name,...labels('alias'),...labels('transNames')].filter(name=>typeof name==='string'&&name.trim());
        const names=[...new Set([...ordinary,...labels('aliases').filter(name=>typeof name==='string'&&name.trim())])];
        const bilingualComplete=typeof artist.name==='string'&&artist.name.trim().length>0&&names.length<=32
          &&['alias','aliases','transNames'].every(key=>artist[key]==null||Array.isArray(artist[key])
            &&artist[key].every(name=>typeof name==='string'&&name.trim().length>0&&name.length<=512&&!/\p{C}/u.test(name)));
        return {id,name:artist.name,names,ordinary,bilingualComplete};
      } catch { context.signal?.throwIfAborted();return null; }
    })();
    memo?.set(id,read);
    return read;
  }

  async namesForArtist(id,context) {
    const cached=this.artistAliases.get(id);if(cached)return cached;
    const profile=await this.readArtistProfile(id,context);
    if(!profile?.ordinary.length)return [];
    const names=[...profile.ordinary];
    // Generated accent variants remain exclusive to the ordinary matcher.
    const latin=names.filter(name=>/\p{Script=Latin}/u.test(name)&&!name.replace(/[\p{Script=Latin}\p{M}\p{N}\p{P}\p{Z}\s]/gu,''))
      .map(name=>name.normalize('NFD').replace(/\p{M}/gu,'').normalize('NFC'));
    names.push(...latin.filter(name=>!names.includes(name)));
    this.artistAliases.set(id,names);
    return names;
  }
  async getLyrics(id,context={}) {
    // An ordinary prefetch may have settled on a legacy LRC after a failed
    // modern endpoint. A donor verdict needs a read with known acquisition outcome.
    if(context.song?.lyricsData&&!context.corroboratedDonor) return context.song.lyricsData;
    // A held row's sheet, read beside the deeper search, is adopted under the
    // caller's own signal instead of being read again: its sheet, its absence
    // or its failure is this read's. A read ended before adoption is read
    // again.
    const handed=!context.corroboratedDonor&&context.song&&handedSheets.get(context.song);
    if(handed&&String(handed.id)===String(id)) {
      handedSheets.delete(context.song);
      const adopted=await handed.adopt(context.signal);
      if(adopted)return adopted.data;
    }
    const decode=data=>{
      if(data?.code!==200)return {valid:false,lyrics:null};
      if(context.song?.artistAliasEvidence?.policy===SPOTIFY_REVIEWED_SOURCE_CAPABILITY) {
        for(const raw of [data.yrc?.lyric,data.lrc?.lyric].filter(value=>typeof value==='string'))
          for(const tag of raw.matchAll(/^\s*\[(ar|ti):([^\]\r\n]*)\]\s*$/gim)) {
            const value=tag[2].trim(),expected=tag[1].toLowerCase()==='ti'?context.song.title:context.song.artist;
            if(value&&normalizeRecordingText(value)!==normalizeRecordingText(expected))throw new RecordingMismatchError('lyric_header_conflict');
          }
      }
      const yrc=parseYRC(data.yrc?.lyric,{songId:id,...(Number.isFinite(context.song?.duration)?{duration:context.song.duration}:{})});
      if(yrc)return {valid:true,lyrics:yrc};
      const lrc=typeof data.lrc?.lyric==='string'?data.lrc.lyric:null;
      const lines=lrc?this.parseLyrics(lrc):[];
      if(lines.some(l=>l.text?.trim()))return {valid:true,lyrics:{lines,source:'netease',songId:id}};
      // Explicit absence and genuinely empty variants are terminal. A failed
      // nonempty YRC/LRC decode with no readable sibling is an invalid payload,
      // even when its JSON field types look right, and needs the legacy route.
      const variants=[lrc,data.yrc?.lyric].filter(value=>typeof value==='string');
      return {valid:data.nolyric===true||data.uncollected===true||(variants.length>0&&variants.every(value=>!value.trim())),lyrics:null};
    };
    let data,result;
    try {
      context.signal?.throwIfAborted();
      data=await fetchJSON(`${this.baseURL}/lyric/new?id=${encodeURIComponent(id)}`,context);
      result=decode(data);
      if(!result.valid)throw new Error('Invalid NetEase lyric payload');
    }catch(error){
      // At most one legacy fallback, sharing the original caller's signal and
      // provider deadline. Cancellation never starts another network operation.
      if(context.signal?.aborted||error.name==='AbortError'||error.code==='provider_timeout'||error.code==='recording_mismatch')throw error;
      data=await fetchJSON(`${this.baseURL}/lyric?id=${encodeURIComponent(id)}`,context);
      result=decode(data);
      if(context.corroboratedDonor) {
        // A readable legacy LRC cannot settle what the failed measured
        // endpoint would have supplied. Only its own complete YRC can.
        const song=context.song,lyrics=cleanLyrics(result.lyrics,{duration:song?.duration,title:song?.title,artist:song?.artist,artists:song?.creditedArtistNames});
        if(!lyrics||lyrics.partial||lyrics.instrumental||!hasCompleteMeasuredVocalTiming({song,lyrics}))throw new Error('NetEase donor timing unavailable');
      }
    }
    if(data?.code!==200||context.corroboratedDonor&&!result.valid) throw new Error('NetEase lyrics unavailable');
    return result.lyrics;
  }
  parseLyrics(raw) { return parseLRC(withoutLRCMetadata(raw)); }
}
