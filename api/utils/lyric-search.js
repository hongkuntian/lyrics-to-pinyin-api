import chinese from 'chinese-conv';
import {fetchJSON,withDeadline} from './fetch-json.js';
import {LRCAPI} from '../music-apis/lrclib.js';
import {NeteaseAPI} from '../music-apis/netease.js';
import {KugouAPI} from '../music-apis/kugou.js';
import {QQMusicAPI} from '../music-apis/qq.js';
import {cleanLyrics} from './lyric-quality.js';
import {validLyricStructure} from './lyric-annotations.js';
import {searchTitle,sameSpotifyTitle,sameRecordingVersions,sameSpotifyRecordingNames,normalizeRecordingText,normalizedAlbum,usableLineTiming} from './recording-match.js';
import {isRejectedLyrics,isRejectedRecordingLyrics} from './rejected-lyrics.js';
import {reviewedQQDetailTitle} from './spotify-reviewed-source.js';
import {validVocalTiming} from './vocal-timing.js';
import {isLatinScriptFallback} from './lyric-script.js';

// Discovery is deliberately separate from recording verification. These source
// capsules never become Song Library documents or playback identities.
const neteaseOrigin='https://netease-cloud-music-api-gules-mu.vercel.app';
const text=(value,max=500)=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/u.test(value);
const sourceID=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value);
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value,allowed)=>object(value)&&Object.keys(value).every(k=>allowed.includes(k));
const finiteDuration=value=>Number.isFinite(value)&&value>0&&value<=86400;
const validHints=h=>h===undefined||(keys(h,['title','artist','artists','album','duration','spotifyItemID','catalogID'])&&text(h.title)&&text(h.artist,1024)
  &&(h.album===undefined||text(h.album,1024))&&(h.duration===undefined||finiteDuration(h.duration))
  &&(h.artists===undefined||(Array.isArray(h.artists)&&h.artists.length>0&&h.artists.length<=32&&h.artists.every(a=>text(a,1024))))
  &&(h.spotifyItemID===undefined||typeof h.spotifyItemID==='string'&&/^[A-Za-z0-9]{22}$/.test(h.spotifyItemID))
  &&(h.catalogID===undefined||sourceID(h.catalogID)));
const rejectionContext=h=>({...h?.spotifyItemID?{recordingProvider:'spotify',recordingItemID:h.spotifyItemID}:{},catalog_id:h?.catalogID});
function similarity(a,b) {
  const x=normalizeRecordingText(a??''),y=normalizeRecordingText(b??'');
  if(!x||!y)return 0;if(x===y)return 1;
  const parts=s=>new Set(Array.from(s).slice(0,-1).map((c,i)=>c+Array.from(s)[i+1]));
  const left=parts(x),right=parts(y);
  return left.size+right.size?2*[...left].filter(v=>right.has(v)).length/(left.size+right.size):0;
}
// Match the player's preview test. A bundled plain transcription has no
// timing advantage over a provider whose words load only on preview.
function score(candidate,hints) {
  if(!hints)return 0;
  const namesMatch=sameSpotifyRecordingNames({...candidate,creditedArtistNames:candidate.artists},
    {title:hints.title,artist:hints.artist,creditedArtistNames:hints.artists??[hints.artist]});
  const delta=finiteDuration(hints.duration)&&finiteDuration(candidate.duration)?Math.abs(candidate.duration-hints.duration):null;
  const duration=delta===null?0.5:1/(1+delta/10);
  const album=hints.album&&normalizedAlbum(hints.album);
  const sameRelease=album&&candidate.album&&album===normalizedAlbum(candidate.album);
  return {namesMatch,durationMatches:delta!==null&&delta<=3,
    score:4*similarity(candidate.title,hints.title)+4*similarity(candidate.artist,hints.artist)+duration
      +(sameRelease?0.5:0.5*similarity(candidate.album,hints.album))
      +(namesMatch&&usableLineTiming(candidate.lines,Math.min(candidate.duration??86400,hints.duration??86400))?0.05:0)
      -(isLatinScriptFallback({target:hints,lines:candidate.lines})?3:0)};
}
const rank=(candidate,hints)=>({...candidate,...(hints?score(candidate,hints):{namesMatch:false,durationMatches:false,score:0})});
const lrclib=new LRCAPI(),netease=new NeteaseAPI(),kugou=new KugouAPI(),qq=new QQMusicAPI();
const sourceLines=(lyrics,duration=7200)=>{
  const lines=lyrics?.lines?.map(l=>({text:l.text,...(Number.isFinite(l.timestamp)&&l.timestamp>=0?{timestamp:l.timestamp}:{})}));
  if(!lines?.length||lines.length>250||lines.some(l=>!text(l.text,4000))||Buffer.byteLength(JSON.stringify(lines))>180000)return null;
  const timed=lines.map((l,i)=>({...l,...(validVocalTiming(lyrics.lines[i],{duration})?{vocalTiming:lyrics.lines[i].vocalTiming}:{})}));
  // Optional cues cannot turn a readable transcription into an oversized miss.
  return Buffer.byteLength(JSON.stringify(timed))<=180000?timed:lines;
};
// Only canonical, row-bound cue evidence is additive preview metadata. Keep
// the exact same evidence through selected admission; a public speaker ID alone
// never protects words that resemble metadata.
const sourceEvidence=(lyrics,lines)=>validLyricStructure(lyrics?.lyricStructure,lines.map(l=>({original:l.text})))
  &&lyrics.lyricStructure.occurrences.some(o=>o.sourcePrefix)?{lyricStructure:structuredClone(lyrics.lyricStructure)}:{};
function fromLRCLIB(raw,hints) {
  if(!raw||!sourceID(String(raw.id))||!text(raw.trackName)&&!text(raw.name)||!text(raw.artistName,1024))return null;
  const lyrics=lrclib.lyricsFromRecord(raw,rejectionContext(hints)),lines=sourceLines(lyrics);if(!lines)return null;
  return {provider:'lrclib',itemID:String(raw.id),title:raw.trackName??raw.name,artist:raw.artistName,
    ...(text(raw.albumName,1024)?{album:raw.albumName}:{}),...(finiteDuration(raw.duration)?{duration:raw.duration}:{}),lines,...sourceEvidence(lyrics,lines)};
}
function fromNetEase(raw) {
  const artists=raw?.artists??raw?.ar;
  if(!raw||!sourceID(String(raw.id))||!text(raw.name)||!Array.isArray(artists)||!artists.length||artists.length>32||artists.some(a=>!text(a.name,1024)))return null;
  const duration=(raw.duration??raw.dt)/1000,album=(raw.album??raw.al)?.name;
  return {provider:'netease',itemID:String(raw.id),title:raw.name,artist:artists.map(a=>a.name).join(' & '),artists:artists.map(a=>a.name),
    ...(text(album,1024)?{album}:{}),...(finiteDuration(duration)?{duration}:{})};
}
async function searchLRCLIB(query,hints,signal) {
  const queries=[{q:query}];
  if(hints&&normalizeRecordingText(query).includes(normalizeRecordingText(hints.title)))
    queries.push(...[...new Set([chinese.sify(hints.title),chinese.tify(hints.title)])].map(track_name=>({track_name})));
  const pages=await Promise.allSettled(queries.slice(0,3).map(params=>fetchJSON('https://lrclib.net/api/search?'+new URLSearchParams(params),{signal})));
  if(pages.every(p=>p.status==='rejected'))throw new Error('provider_unavailable');
  return pages.flatMap(p=>p.status==='fulfilled'&&Array.isArray(p.value)?p.value.slice(0,100):[]);
}
async function searchNetEase(query,_hints,signal) {
  const page=await fetchJSON(neteaseOrigin+'/search?'+new URLSearchParams({keywords:chinese.sify(query),limit:'30'}),{signal});
  if(page.code!==200||!Array.isArray(page.result?.songs))throw new Error('provider_unavailable');
  return page.result.songs.slice(0,30);
}
async function previewLRCLIB(id,signal) {return fetchJSON('https://lrclib.net/api/get/'+id,{signal});}
async function previewNetEase(id,signal) {
  const page=await fetchJSON(neteaseOrigin+'/song/detail?ids='+id,{signal});
  const raw=page.code===200&&page.songs?.length===1?page.songs[0]:null;
  const candidate=fromNetEase(raw);if(!candidate||candidate.itemID!==id)return null;
  const lyrics=cleanLyrics(await netease.getLyrics(id,{signal,song:candidate}),{title:candidate.title,artist:candidate.artist,duration:candidate.duration});
  const lines=sourceLines(lyrics,candidate.duration);return lines?{...candidate,lines,...sourceEvidence(lyrics,lines)}:null;
}
async function searchKugou(query,hints,signal) {return kugou.searchLyrics(query,{signal,duration:hints?.duration});}
const fromKugou=raw=>raw&&sourceID(String(raw.id))&&text(raw.title)&&text(raw.artist,1024)&&finiteDuration(raw.duration)
  ?{provider:'kugou',itemID:String(raw.id),title:raw.title,artist:raw.artist,duration:raw.duration}:null;
async function previewKugou(id,signal,context) {
  const raw=await kugou.previewLyrics(id,context.query,{signal,duration:context.hints?.duration});
  const candidate=fromKugou(raw),lines=sourceLines(raw?.lyricsData,raw?.duration);
  return candidate&&lines?{...candidate,lines,...sourceEvidence(raw.lyricsData,lines)}:null;
}
async function searchQQ(query,hints,signal) {return qq.searchLyrics(query,{signal});}
function fromQQ(raw) {
  if(!raw||!sourceID(raw.id)||!text(raw.title)||!text(raw.artist,1024)||!finiteDuration(raw.duration))return null;
  const artists=raw.creditedArtistNames;
  return {provider:'qq',itemID:raw.id,title:raw.title,artist:raw.artist,duration:raw.duration,
    ...(text(raw.album,1024)?{album:raw.album}:{}),
    ...(Array.isArray(artists)&&artists.length&&artists.length<=32&&artists.every(a=>text(a,1024))?{artists}:{})};
}
async function previewQQ(id,signal) {
  const raw=await qq.previewLyrics(id,{signal});
  const candidate=fromQQ(raw?.song),lines=sourceLines(raw?.lyrics,candidate?.duration);
  return candidate&&lines?{...candidate,lines,...sourceEvidence(raw.lyrics,lines)}:null;
}

function limitSearchResults(ranked,providers) {
  const limit=20;
  if(!providers.includes('qq')||ranked.length<=limit)return ranked.slice(0,limit);
  // The QQ opt-in serves manual comparison. Keep each returning source
  // visible in the provider filter even when one provider dominates the rank.
  const retained=new Set(providers.map(provider=>ranked.find(candidate=>candidate.provider===provider)).filter(Boolean));
  for(const candidate of ranked) {
    if(retained.size===limit)break;
    retained.add(candidate);
  }
  return ranked.filter(candidate=>retained.has(candidate));
}

/// Shared by explicit learning-source admission and the independent preview API.
/// Returned words/labels come from fixed providers, never caller supplied text.
export function createLyricSourceLoader(dependencies={}) {
  const previews={lrclib:dependencies.previewLRCLIB??previewLRCLIB,netease:dependencies.previewNetEase??previewNetEase,
    kugou:dependencies.previewKugou??previewKugou,qq:dependencies.previewQQ??previewQQ};
  return async({provider,itemID,query,hints},signal)=>{
    if(!Object.hasOwn(previews,provider)||!sourceID(itemID)||!validHints(hints)
      ||(query!==undefined&&!text(query))||(provider==='kugou'&&!text(query)))return null;
    const raw=await previews[provider](itemID,signal,{query,hints});
    const candidate=provider==='lrclib'?fromLRCLIB(raw,hints):raw;
    if(!candidate||candidate.provider!==provider||candidate.itemID!==itemID||!text(candidate.title)||!text(candidate.artist,1024))return null;
    const lines=sourceLines({lines:candidate.lines},candidate.duration);
    if(!lines||isRejectedLyrics(provider,itemID,lines)||isRejectedRecordingLyrics(lines,rejectionContext(hints))
      ||(candidate.lyricStructure&&!validLyricStructure(candidate.lyricStructure,lines.map(l=>({original:l.text})))))return null;
    return {provider,itemID,title:candidate.title,artist:candidate.artist,
      ...(text(candidate.album,1024)?{album:candidate.album}:{}),
      ...(finiteDuration(candidate.duration)?{duration:candidate.duration}:{}),
      ...(Array.isArray(candidate.artists)&&candidate.artists.length<=32&&candidate.artists.every(a=>text(a,1024))?{artists:candidate.artists}:{}),lines,...sourceEvidence(candidate,lines)};
  };
}
// Only the prefilled manual picker may inspect other providers' previews.
// Never replace a custom query or turn a shorter playback clock into a match.
function manualSearch(body,providers) {
  const h=body.hints;
  if(!h?.spotifyItemID||!h.album||!h.duration||h.artists?.length>1
    ||!providers.includes('qq')||!providers.includes('lrclib')
    ||body.query!==(h.title+' '+h.artist).trim())return null;
  const title=searchTitle(h.title);
  return title&&title+' '+h.artist;
}

const sung=lines=>lines.filter(l=>normalizeRecordingText(l.text));
function agreesWithReference(lines,reference,duration) {
  if(!usableLineTiming(lines,duration)||!lines.every(l=>validVocalTiming(l,{duration})))return false;
  const rows=sung(lines);
  return rows.length===reference.length&&rows.every((line,i)=>
    normalizeRecordingText(line.text)===normalizeRecordingText(reference[i].text)
    &&Math.abs(line.timestamp-reference[i].timestamp)<=0.5);
}

// A line sheet can help find word timing without authorizing it. Check one
// unambiguous edition per provider, retaining the source's labels and clock.
async function measuredChoices(ranked,h,artistIDs,namesForArtist,loadSource,deadline) {
  // A slow second preview cannot erase a successful first one.
  const optional=work=>Date.now()<deadline?withDeadline(work,Math.max(1,deadline-Date.now())).catch(()=>null):null;
  // A reviewed result can still be buried by conflicting line sheets or
  // translated credits. Check its current preview alongside the reference.
  const reviewed=ranked.find(c=>reviewedQQDetailTitle(h,c));
  const preview=(provider,itemID)=>optional(signal=>loadSource({provider,itemID,hints:h},signal));
  const checked=reviewed&&preview('qq',reviewed.itemID);
  const others=await referenceChoices(ranked,h,artistIDs,namesForArtist,optional,preview,reviewed?['netease']:['qq','netease']);
  const current=await checked;
  if(current&&current.title===reviewedQQDetailTitle(h,current)
    &&usableLineTiming(current.lines,h.duration)&&current.lines.every(l=>validVocalTiming(l,{duration:h.duration})))
    return [{...reviewed,...current},...others];
  return others;
}

async function referenceChoices(ranked,h,artistIDs,namesForArtist,optional,readPreview,providers) {
  const references=ranked.filter(c=>c.provider==='lrclib'&&c.namesMatch&&c.album
    &&sameRecordingVersions(c,h)&&normalizedAlbum(c.album)===normalizedAlbum(h.album)&&usableLineTiming(c.lines,h.duration));
  if(references.length!==1||!(references[0].duration>h.duration+3)
    ||ranked.some(c=>c.namesMatch&&c.durationMatches))return [];
  const anchor=references[0],reference=sung(anchor.lines);
  if(reference.length<8)return [];
  const pool=ranked.filter(c=>['qq','netease'].includes(c.provider)
    &&Math.abs(c.duration-anchor.duration)<=0.5&&c.artists?.length===1
    &&sameSpotifyTitle(c.title,h.title)&&sameRecordingVersions(c,h));
  const artists=new Set([normalizeRecordingText(h.artist)]);
  // Require a single NetEase profile shared with the QQ search result.
  // A close duration and similar title alone routinely pick a cover.
  const native=pool.filter(c=>c.provider==='netease'&&!c.namesMatch&&artistIDs.has(c.itemID)
    &&pool.some(q=>q.provider==='qq'&&q.artist===c.artist));
  if(native.length===1) {
    const names=await optional(signal=>namesForArtist(artistIDs.get(native[0].itemID),{signal}))??[];
    const aliases=names.map(normalizeRecordingText),name=normalizeRecordingText(native[0].artist);
    if(aliases.includes(name)&&aliases.includes(normalizeRecordingText(h.artist)))artists.add(name);
  }
  const checks=await Promise.all(providers.map(async provider=>{
    const matches=pool.filter(c=>c.provider===provider&&artists.has(normalizeRecordingText(c.artist)));
    if(matches.length!==1)return;
    const c=matches[0],preview=await readPreview(provider,c.itemID);
    if(!preview||preview.artist!==c.artist||preview.title!==c.title||preview.album!==c.album
      ||preview.duration!==c.duration||!agreesWithReference(preview.lines,reference,h.duration))return;
    return {...c,...preview};
  }));
  return checks.filter(Boolean);
}

export function createLyricSearchService(dependencies={}) {
  const searchers={lrclib:dependencies.searchLRCLIB??searchLRCLIB,netease:dependencies.searchNetEase??searchNetEase,
    kugou:dependencies.searchKugou??searchKugou,qq:dependencies.searchQQ??searchQQ};
  const sourceCandidate={lrclib:fromLRCLIB,netease:fromNetEase,kugou:fromKugou,qq:fromQQ};
  const loadSource=createLyricSourceLoader(dependencies);
  const timeout=dependencies.searchTimeoutMs??5000;
  const namesForArtist=dependencies.namesForArtist??netease.namesForArtist.bind(netease);
  return async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    const body=req.body,fail=()=>res.status(400).json({version:1,code:'invalid_request'});
    if(req.method!=='POST'||!object(body))return fail();
    if(body.action==='search_lyrics') {
      const providers=body.providers??['lrclib','netease'];
      if(!keys(body,['action','query','hints','providers'])||!text(body.query)||!validHints(body.hints)
        ||!Array.isArray(providers)||!providers.length||providers.length>Object.keys(searchers).length||new Set(providers).size!==providers.length
        ||providers.some(p=>!Object.hasOwn(searchers,p)))return fail();
      const manual=manualSearch(body,providers),artistIDs=new Map(),deadline=Date.now()+timeout;
      const pages=await Promise.all(providers.map(async provider=>{
        const search=searchers[provider];
        const query=manual&&['netease','qq'].includes(provider)?manual:body.query;
        try {const raw=await withDeadline(signal=>search(query,body.hints,signal),timeout);
          if(manual&&provider==='netease'&&Array.isArray(raw))for(const row of raw.slice(0,300)) {
            const artists=row?.artists??row?.ar;
            if(artists?.length===1&&sourceID(String(artists[0]?.id)))artistIDs.set(String(row.id),String(artists[0].id));
          }
          return {provider,candidates:(Array.isArray(raw)?raw:[]).slice(0,300).map(r=>sourceCandidate[provider](r,body.hints)).filter(Boolean)};
        }catch{return {provider,candidates:[],failed:true};}
      }));
      const unavailable=pages.filter(p=>p.failed).map(p=>p.provider);
      if(unavailable.length===pages.length)return res.status(502).json({version:1,code:'provider_unavailable'});
      const unique=new Map();
      for(const candidate of pages.flatMap(p=>p.candidates))unique.set(candidate.provider+':'+candidate.itemID,rank(candidate,body.hints));
      const ranked=[...unique.values()].sort((a,b)=>Number(b.namesMatch)-Number(a.namesMatch)||b.score-a.score||a.provider.localeCompare(b.provider)||a.itemID.localeCompare(b.itemID,'en',{numeric:true}));
      const measured=manual?await measuredChoices(ranked,body.hints,artistIDs,namesForArtist,loadSource,deadline):[];
      const candidates=limitSearchResults([...measured,...ranked.filter(c=>
        !measured.some(m=>m.provider===c.provider&&m.itemID===c.itemID))],providers);
      // Keep metadata choices even when several complete transcriptions exceed
      // the transport budget; those words can be requested explicitly later.
      let bytes=0;for(const c of candidates){bytes+=Buffer.byteLength(JSON.stringify(c));if(bytes>500000){delete c.lines;delete c.lyricStructure;}}
      return res.status(200).json({version:1,candidates,unavailable});
    }
    if(body.action==='preview_lyrics') {
      if(!keys(body,['action','provider','itemID','hints','query'])||!Object.hasOwn(searchers,body.provider)||!sourceID(body.itemID)||!validHints(body.hints)
        ||(body.query!==undefined&&!text(body.query))||(body.provider==='kugou'&&!text(body.query)))return fail();
      try {
        const candidate=await withDeadline(signal=>loadSource(body,signal),timeout);
        if(!candidate)
          return res.status(404).json({version:1,code:'lyrics_absent'});
        return res.status(200).json({version:1,candidate});
      }catch{return res.status(502).json({version:1,code:'provider_unavailable'});}
    }
    return fail();
  };
}
