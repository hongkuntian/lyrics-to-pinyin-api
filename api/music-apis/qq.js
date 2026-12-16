import {bilingualRelease} from '../utils/catalog-artist.js';
import fetch from 'node-fetch';
import {BaseMusicAPI} from './base.js';
import {qqLanguageObservations,bindProviderLanguageObservations} from '../utils/provider-language-evidence.js';
import {cleanLyrics} from '../utils/lyric-quality.js';
import {parseLRC} from '../utils/lrc.js';
import {decryptQRC} from '../utils/vendor/qq-qrc-codec.js';
import {parseQRC,qrcBody} from '../utils/qq-qrc.js';
import {sameRecordingNames,sameRecordingVersions,recordingNames,normalizeRecordingText,normalizedAlbum,sameIdentityAlbum,stripTitleDescription,stripDouyinDashDescription,stripThemeDescriptionSuffix,recordingScore,findRecording,RecordingMismatchError,searchTitle,sameSpotifyTitle,creditSegmentations,displayAddsOnlyEdition,languageMarkerCandidate,qqLanguageMarkerTitle,titleStem,albumTrackStems,spotifyGateFailure} from '../utils/recording-match.js';
import {simplifyRecordingScript} from '../utils/recording-script.js';
import {buildArtistIdentityEvidence,qqIdentityRelease,spotifyArtistLink} from '../utils/artist-alias-recovery.js';
import {reviewedSpotifySourceID,bindReviewedSpotifySource,reviewedSpotifySource,validReviewedClockSheet} from '../utils/spotify-reviewed-source.js';
import {needsTimingDiscovery} from '../utils/lyric-selection.js';
import {qualifyLyricTiming} from '../utils/timing-plausibility.js';
import {titleLanguages} from '../utils/provider-dialect.js';

// QQ's legacy search (client_search_cp) is read from shc.y.qq.com. From
// 2026-12-09 to about 15:45 UTC on 2026-12-13 the same route on c.y.qq.com
// answered HTTP 500, mostly after about 5.7 s, to every query, while
// shc.y.qq.com answered it with the same leading rows (8 of 8 queries on
// 2026-12-13 listed 30 rows in 1.6-4.4 s). Smartbox stays on c.y.qq.com.
const maxBytes=512*1024,smartboxOrigin='https://c.y.qq.com',legacySearchOrigin='https://shc.y.qq.com',musicuOrigin='https://u.y.qq.com';
const comm={ct:24,cv:4747474,format:'json',inCharset:'utf-8',outCharset:'utf-8',notice:0,platform:'yqq.json',needNewCode:1,g_tk:5381,chid:'0'};
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const scalar=(v,max=500)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!/\p{Surrogate}|[\u0000-\u001f]/u.test(v);
const id=v=>((typeof v==='string'&&/^[1-9]\d{0,19}$/.test(v))||Number.isSafeInteger(v))&&Number.isSafeInteger(Number(v))&&Number(v)>0?String(v):null;
const mid=v=>typeof v==='string'&&/^[A-Za-z0-9]{14}$/.test(v);
const providerError=()=>new Error('QQ provider unavailable');
const mismatch=()=>new RecordingMismatchError();
// Only a fresh structured detail binds display labels to these source IDs.
// Copied/serialized song properties are evidence, not alias authority.
const boundLabels=new WeakMap();
const languageEvidence=new WeakMap();
const explicitSheets=new WeakSet();
// The QQ album each row names (ID and MID), for the language-marker check.
const albumRefs=new WeakMap();
function cancelled(signal){if(signal?.aborted)throw Object.assign(new Error('Lookup cancelled'),{name:'AbortError'});}

// Fixed origins, no account headers or redirects, and bounded response streams.
async function requestJSON(url,payload,context) {
 cancelled(context.signal);const transport=context.fetchFn??fetch;
 try {
  const expected=new URL(url).origin;if(![smartboxOrigin,legacySearchOrigin,musicuOrigin].includes(expected))throw providerError();
  const response=await transport(String(url),{signal:context.signal,redirect:'error',size:maxBytes,
   method:payload?'POST':'GET',headers:{'User-Agent':'Lyrica/2.3.0',Referer:'https://y.qq.com/',...(payload?{'Content-Type':'application/json'}:{})},
   ...(payload?{body:JSON.stringify(payload)}:{})});
  if(!response.ok||(response.url&&new URL(response.url).origin!==expected)||Number(response.headers?.get?.('content-length'))>maxBytes)throw providerError();
  let data;
  if(response.body?.[Symbol.asyncIterator]) {
   const chunks=[];let bytes=0;
   for await(const value of response.body){cancelled(context.signal);const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);bytes+=chunk.length;if(bytes>maxBytes){response.body.destroy?.();throw providerError();}chunks.push(chunk);}
   data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes)));
  }else if(typeof response.text==='function') {
   const raw=await response.text();if(typeof raw!=='string'||Buffer.byteLength(raw)>maxBytes||/\p{Surrogate}/u.test(raw))throw providerError();data=JSON.parse(raw);
  }else data=await response.json();
  cancelled(context.signal);
  if(!object(data)||Buffer.byteLength(JSON.stringify(data))>maxBytes||data.code!==0)throw providerError();return data;
 }catch(error){
  if(error.name==='AbortError'||context.signal?.aborted)throw Object.assign(new Error('Lookup cancelled'),{name:'AbortError'});
  throw providerError(); // Transport messages can contain URLs or response bodies.
 }
}
async function service(module,method,param,context) {
 const data=await requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,{comm,req:{module,method,param}},context);
 if(!object(data.req)||!Number.isSafeInteger(data.req.code))throw providerError();return data.req;
}
function completeTitle(primary,subtitle) {
 if(!scalar(primary)||subtitle!==undefined&&subtitle!==''&&!scalar(subtitle))return null;
 return subtitle&&!primary.includes(subtitle)?`${primary} (${subtitle})`:primary;
}
// An open marker list cannot prove that an unknown annotation is harmless.
// Keep every complete annotation/suffix as edition evidence except these
// closed release labels and reviewed, freshly source-bound sheet semantics.
const releaseLabel=/^(?:(?:super\s+|digital\s+)?deluxe(?:\s+edition)?|expanded\s+edition|standard\s+edition|single|ep|lp|album|bonus\s+tracks?|disc\s+\d{1,2}|cd\s*\d{1,2})$/iu;
const materialWords=/(?<![\p{L}\p{N}])(?:live|remaster(?:ed)?|re[\s-]?record(?:ed|ing)?|remix|mix(?:ed)?|version|edition|edit(?:ed)?|mono(?:phonic)?|stereo(?:phonic)?|instrumental|karaoke|acoustic|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|sped(?:\s+up)?|speed(?:\s+up)?|slowed(?:\s+down)?|nightcore|daycore|pitch(?:ed)?|dub|surround|spatial|dolby)(?![\p{L}\p{N}])|版本?|混音|现场|現場|演唱会|演唱會|重制|重製|重录|重錄|再录|再錄|伴奏|纯音乐|純音樂|不插电|不插電|清唱|翻唱|剪辑|剪輯|单声道|單聲道|立体声|立體聲|加速|减速|減速|ライブ|ライヴ|リミックス|バージョン|ヴァージョン|リマスター|モノラル|ステレオ|再録|라이브|리믹스|버전|리마스터|스테레오|모노|재녹음/iu;
const descriptorSet=values=>[...new Set(values)].sort();
const sameDescriptors=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function editionDetails(value,{album=false,information=[]}={}) {
 if(value===undefined||value==='')return {base:'',canonical:'',descriptors:[]};
 if(!scalar(value,1000))return null;
 const text=value.normalize('NFKC').trim(),pairs={'(':')','[':']','{':'}','【':'】','「':'」','『':'』'},closers=new Set(Object.values(pairs));
 const pieces=[];let plain='',at=0;
 while(at<text.length) {
  const char=text[at];
  if(!pairs[char]){if(closers.has(char))return null;plain+=char;at++;continue;}
  if(plain){pieces.push({plain});plain='';}
  const start=at++,stack=[pairs[char]];
  while(at<text.length&&stack.length) {
   const next=text[at++];if(pairs[next]){stack.push(pairs[next]);if(stack.length>8)return null;}
   else if(closers.has(next)&&stack.pop()!==next)return null;
  }
  if(stack.length)return null;
  pieces.push({raw:text.slice(start,at),label:text.slice(start+1,at-1).trim()});if(pieces.length>64)return null;
 }
 if(plain)pieces.push({plain});
 const outside=pieces.filter(p=>p.plain!==undefined).map(p=>p.plain).join(' '),suffixes=outside.split(/\s+[-–—:|]\s+/u);
 let base=suffixes.shift().trim(),canonical='',descriptors=[];
 for(const piece of pieces) {
  if(piece.plain!==undefined){canonical+=piece.plain;continue;}
  const label=piece.label;if(!label)continue;
  const reviewed=information.some(rule=>normalizeRecordingText(outside)===rule.base&&normalizeRecordingText(label)===rule.label);
  const credits=/^(?:feat\.?|ft\.?|featuring|with)\s+\S/iu.test(label);
  const description=stripTitleDescription(`x (${label})`)==='x';
  if(reviewed||album&&releaseLabel.test(label)||credits||description&&!materialWords.test(label))continue;
  descriptors.push(normalizeRecordingText(label));canonical+=piece.raw;
 }
 for(const suffix of suffixes)if(suffix.trim()&&!(album&&releaseLabel.test(suffix.trim())))descriptors.push(normalizeRecordingText(suffix));
 // Bare album names remain release names. Explicitly qualified trailing
 // editions and live-venue phrases retain their entire supplied descriptor.
 if(album) {
  base=base.replace(/\s+(?:(?:super\s+|digital\s+)?deluxe(?:\s+edition)?|expanded\s+edition|standard\s+edition)$/iu,'');
  const remaster=/(?:^|\s)((?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+(?:version|edition))?)$/iu.test(base);
  const live=/\blive\s+(?:at|in|from|on|recordings?|performances?)\b.*$/iu.exec(base);
  const qualified=/\bacoustic\s+sessions?\b|\bre[\s-]?record(?:ed|ing)?\b|\b(?:sped|slowed|dolby|atmos|spatial|surround|reverb)\b|\bspeed\s+up\b|\bpitch(?:ed)?\s+(?:shift|up|down|[+-]?\d)/iu.test(base);
  const tail=/(?<![\p{L}\p{N}])(?:live|mix(?:ed)?|remix|version|edition|edit(?:ed)?|mono(?:phonic)?|stereo(?:phonic)?|instrumental|karaoke|acoustic|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|nightcore|daycore|reverb)(?:\s+\d{4})?$|\b\d+(?:\.\d+)?x$|\b\d{2,3}\s*bpm$/iu.test(base);
  const localized=materialWords.test(base.replace(/\p{Script=Latin}+/gu,''));
  // Without a delimiter the recording/release boundary is ambiguous. Retain
  // the complete qualified label rather than dropping earlier descriptors.
  if(remaster||live||qualified||tail||localized)descriptors.push(normalizeRecordingText(base));
 }else if(materialWords.test(base))descriptors.push(normalizeRecordingText(base));
 const titleText=canonical.replace(/\s*\((?:feat\.?|ft\.?|featuring|with)\s+[^()]+\)/giu,'');
 return {base:normalizeRecordingText(base),canonical:normalizeRecordingText(titleText),descriptors:descriptorSet(descriptors)};
}
function metadata(raw,detail=false,allowMissingAlbum=false) {
 if(!object(raw))return null;
 const songID=id(detail?raw.id:raw.songid),songMID=detail?raw.mid:raw.songmid;
 const primary=detail?(raw.name||raw.title):raw.songname,display=detail?(raw.title||raw.name):primary;
 const fullTitle=completeTitle(display,raw.subtitle);let title=fullTitle;
 const album=detail?(raw.album?.title||raw.album?.name):raw.albumname;
 const albumID=id(detail?raw.album?.id:raw.albumid),albumMID=detail?raw.album?.mid:raw.albummid;
 const completeAlbum=scalar(album)&&albumID&&mid(albumMID);
 if(!songID||!mid(songMID)||!scalar(primary)||!title||title.length>1000||(!completeAlbum&&!allowMissingAlbum)
  ||(detail&&raw.title!==undefined&&raw.title!==''&&!scalar(raw.title))
  ||(detail&&raw.name!==undefined&&raw.name!==''&&!scalar(raw.name))
  ||!Number.isSafeInteger(raw.interval)||raw.interval<=0||raw.interval>7200||!Array.isArray(raw.singer)||!raw.singer.length||raw.singer.length>48
  ||raw.singer.some(s=>!object(s)||!id(s.id)||!mid(s.mid)||!scalar(s.name,1024)
    ||detail&&s.title!==undefined&&s.title!==''&&!scalar(s.title,1024))
  ||(raw.explicit!==undefined&&typeof raw.explicit!=='boolean')||(raw.isrc!=null&&!scalar(raw.isrc,32)))return null;
 const names=raw.singer.map(s=>s.name);
 const artist=names.join(' & '),entities=raw.singer.map(s=>({id:id(s.id),name:s.name}));
 // Reviewed sheet-label semantics only; this never rewrites a request or
 // equates catalog names. Unknown appended translations fail closed.
 const information=detail&&primary==='アイドル'&&normalizeRecordingText(display)===normalizeRecordingText('アイドル (偶像)')&&names.length===1&&names[0]==='YOASOBI'
  ?[{base:normalizeRecordingText('アイドル'),label:normalizeRecordingText('偶像')}]:[];
 let displayAuthority=false,primaryName=null;
 if(detail) {
  const left={title:primary,artist,album,artist_entities:entities},right={...left,title:fullTitle};
  const primaryNames=recordingNames(left),displayNames=recordingNames(right);
  const p=editionDetails(primary,{information}),d=editionDetails(fullTitle,{information}),release=editionDetails(album,{album:true,information});
  if(!p||!d||!release)return null;
  if(p.canonical===d.canonical)d.descriptors=p.descriptors;
  else if(p.descriptors.length&&d.descriptors.length||p.base!==d.base)return null;
  const required=descriptorSet([...p.descriptors,...d.descriptors,...release.descriptors]);
  const credits=descriptorSet([...primaryNames.credits,...displayNames.credits]);
  const complete=(parts,names)=>sameDescriptors(descriptorSet([...parts.descriptors,...release.descriptors]),required)&&sameDescriptors(names,credits);
  const primaryComplete=complete(p,primaryNames.credits);displayAuthority=complete(d,displayNames.credits);
  if(!primaryComplete&&!displayAuthority)return null;
  title=primaryComplete?primary:fullTitle;
  // Fresh details add only edition wording in the display title, `一路生花`
  // and `一路生花 (Live)`, with the same credits: the sheet header may carry
  // the primary name. Any other display annotation (`(出版风云)`) does not.
  if(!primaryComplete&&displayAuthority&&!p.descriptors.length&&d.descriptors.length&&displayAddsOnlyEdition(primary,fullTitle)
   &&sameDescriptors(primaryNames.credits,displayNames.credits))primaryName=primary;
 }
 const song={source:'qq',id:songID,qqMID:songMID,title,artist,...(completeAlbum?{album}:{}),duration:raw.interval,
  creditedArtistNames:names,creditedArtistIDs:raw.singer.map(s=>id(s.id)),creditedArtistMIDs:raw.singer.map(s=>s.mid),artist_entities:entities,
  providerTitle:detail?(raw.name??raw.title):primary,...(raw.subtitle?{subtitle:raw.subtitle}:{}),
  ...(detail?{providerDisplayTitle:display,providerDisplayArtistNames:raw.singer.map(s=>s.title||s.name)}:{}),
  ...(typeof raw.explicit==='boolean'?{explicit:raw.explicit}:{}),...(raw.isrc?{isrc:raw.isrc}:{})};
 if(completeAlbum)albumRefs.set(song,{id:albumID,mid:albumMID});
 if(detail)boundLabels.set(song,{title:displayAuthority?fullTitle:null,primary:primaryName,artists:song.providerDisplayArtistNames,information});return song;
}
function validateNames(data,song) {
 if(id(data?.songID)!==song.id)throw mismatch();
 const optional=(v,max)=>v===undefined||typeof v==='string'&&v.length<=max&&!/\p{Surrogate}|[\u0000-\u001f]/u.test(v);
 if(!optional(data.songName,1000)||!optional(data.singerName,2048)
  ||data.songName?.trim()&&!matchesTitleLabel(data.songName.trim(),song)
  ||data.singerName?.trim()&&!matchesArtistLabel(data.singerName.trim(),song))throw mismatch();
}
const HEADER_READING_LIMIT=64;
function matchesArtistLabel(value,song,{header=false}={}) {
 const artists=boundLabels.get(song)?.artists;
 const full=()=>sameRecordingNames({...song,artist:value},song)
  ||!!artists&&sameRecordingNames({...song,artist:value},{...song,artist:artists.join(' & ')});
 // QQ's structured singer echo names every performer.
 if(!header)return full();
 // A sheet header is read as whole names: QQ's structured singer list names
 // each performer once, by its catalog name and its display name. The header
 // splits only at credit separators into such whole names, each naming a
 // distinct performer, and every reading must name the same set of singer IDs.
 // A duet's own sheet may name only some of its performers, `[ar:孙楠]` on the
 // 孙楠 & 韩红 recording. A header that can name two different sets (a
 // compound name equal to two other performers' names joined by `&`, or two
 // performers sharing a name) is ambiguous and refused, whatever the
 // full-credit comparison says.
 const names=song.creditedArtistNames??[],ids=song.creditedArtistIDs??[];
 const performers=names.map((name,index)=>new Set([name,artists?.[index]].filter(text=>typeof text==='string'&&text.trim()).map(normalizeRecordingText)));
 // Every textual reading is read, up to a bound; a header with more readings
 // than the bound is refused as ambiguous.
 const readings=creditSegmentations(value,performers.flatMap(set=>[...set]),{limit:HEADER_READING_LIMIT});
 if(readings.length>=HEADER_READING_LIMIT)return false;
 const covered=new Set();
 for(const segments of readings) {
  const assign=(at,used)=>{
   if(covered.size>1)return;if(at===segments.length){covered.add([...used].map(index=>String(ids[index]??`#${index}`)).sort().join(','));return;}
   performers.forEach((set,index)=>{if(!used.has(index)&&set.has(segments[at]))assign(at+1,new Set([...used,index]));});
  };
  assign(0,new Set());
 }
 // A whole-name reading decides: it must name one set of distinct performers
 // (`[ar:Test & Test]` names one Test twice and is refused).
 if(readings.length)return covered.size===1;
 // No whole-name reading (another script or spelling of the full credit):
 // the full-credit comparison, unless two performers share a name.
 const shared=performers.some((set,index)=>performers.some((other,at)=>at>index&&[...set].some(name=>other.has(name))));
 return !shared&&full();
}
function matchesCoreTitle(value,song,reference=song.title) {
 const information=boundLabels.get(song)?.information;
 const a=editionDetails(value,{information}),b=editionDetails(reference,{information});
 return !!a&&!!b&&sameRecordingNames({...song,title:value},{...song,title:reference})
  &&(a.canonical===b.canonical||sameDescriptors(a.descriptors,b.descriptors));
}
function matchesTitleLabel(value,song) {
 if(matchesCoreTitle(value,song))return true;
 const display=boundLabels.get(song)?.title;
 if(display&&matchesCoreTitle(value,song,display))return true;
 // QQ's source-owned sheet may append an informational Grammy award label.
 // This closed descriptor grammar excludes guests and recording versions;
 // its remaining base must still exactly match the selected catalog source.
 const award=/^(.+?)\s*(?:\([0-9]{1,3}届格莱美获奖歌曲\)|（[0-9]{1,3}届格莱美获奖歌曲）)$/u.exec(value);
 return !!award&&matchesCoreTitle(award[1].trim(),song);
}
// The legacy search carries only the display title. Its bundled detail can
// prove a primary sheet name without making the search row a fresh detail
// for artist admission, explicit labels or a later recovery search.
const legacyPrimary=new WeakMap();
function bindLegacyPrimary(song,detail) {
 if(detail?.code!==0||!object(detail.data?.track_info))return;
 const fresh=metadata(detail.data.track_info,true),primary=fresh&&boundLabels.get(fresh)?.primary;
 if(!primary||song.id!==fresh.id||song.qqMID!==fresh.qqMID||song.duration!==fresh.duration
  ||song.title!==fresh.title||song.album!==fresh.album||song.explicit!==fresh.explicit||song.isrc!==fresh.isrc
  ||!sameDescriptors(song.creditedArtistIDs,fresh.creditedArtistIDs)||!sameDescriptors(song.creditedArtistMIDs,fresh.creditedArtistMIDs)
  ||!sameDescriptors(song.creditedArtistNames,fresh.creditedArtistNames))return;
 const a=albumRefs.get(song),b=albumRefs.get(fresh);
 if(a&&b&&a.id===b.id&&a.mid===b.mid)legacyPrimary.set(song,primary);
}
function matchesSheetTitle(value,song,context,sourceOnly=false) {
 if(matchesTitleLabel(value,song))return true;
 // The sheet header may carry the song's own primary name, `[ti:一路生花]`,
 // when fresh details add only the edition in the display title (metadata).
 // QQ's structured song name still has to match the title itself.
 const primary=boundLabels.get(song)?.primary??(context.recordingProvider==='spotify'&&legacyPrimary.has(song)
  &&sameIdentityAlbum(song,context)&&compatible(song,context)?legacyPrimary.get(song):null);
 if(primary&&normalizeRecordingText(value)===normalizeRecordingText(primary))return true;
 // A row admitted through its album check may carry a sheet that names the
 // title without the bare dialect marker (`[ti:K歌之王]` for `K歌之王 (国语)`).
 const unmarked=!sourceOnly&&qqLanguageMarkerTitle(song,context);
 if(unmarked&&matchesCoreTitle(value,song,unmarked))return true;
 // A source-only preview may trust an explicit flag from freshly read exact
 // QQ details. Automatic matching still requires the original catalog proof.
 const allowsCaption=sourceOnly?song.explicit===true
  :explicitSheets.has(song)&&context.explicit===true&&song.explicit!==false&&compatible(song,context);
 if(!allowsCaption)return false;
 const label=/^(.+?)\s*(?:\(Explicit\)|（Explicit）)$/u.exec(value);
 return !!label&&matchesCoreTitle(label[1].trim(),song);
}
function validateHeaders(raw,song,context,sourceOnly) {
 const labels=[];
 for(const match of raw.matchAll(/^\s*\[(ar|al|ti):([^\]\r\n]*)\]\s*$/gim)) {
  const kind=match[1].toLowerCase(),value=match[2].trim();if(!value)continue;
  if(!scalar(value,kind==='ar'?2048:1000)||labels.length>=32)throw mismatch();
  if(kind==='ar'&&!matchesArtistLabel(value,song,{header:true})||kind==='ti'&&!matchesSheetTitle(value,song,context,sourceOnly))throw mismatch();
  // Sheet release labels are informational and never replace song.album.
  labels.push({kind,value:match[2]});
 }
 return labels;
}
function clean(value,song) {
 // A time-zero credit can use QQ's primary title without the event
 // subtitle. Keep the full title for matching the recording and headers.
 const first=value.lines[0];
 const heading=song.subtitle&&song.providerTitle&&first?.timestamp===0&&first.text===song.providerTitle+' - '+song.artist;
 return bindProviderLanguageObservations(
  cleanLyrics(value,{duration:song.duration,title:heading?song.providerTitle:song.title,artist:song.artist,artists:song.creditedArtistNames}),song,languageEvidence.get(song),
  {field:'/data/lyric',format:value.timingSource?.source?.endsWith(':qrc')?'qrc':'lrc'});
}
function compatibleVersions(song,request) {
 // Apple name scoring predates clean/explicit album markers. QQ must retain
 // every rendition marker even when a primary/display title moved it to album.
 // An explicit request flag can qualify that one marker; it cannot erase Clean,
 // Live, Remix, guests, or any other recording distinction.
 const classified=value=>request.explicit===true?{...value,title:`${value.title} (Explicit)`}:value;
 if(!sameRecordingVersions(classified(song),classified(request)))return false;
 // A reviewed Spotify source (spotify-reviewed-source.js) is bound to this
 // exact request with its reviewed title, album, performers and duration.
 if(reviewedSpotifySource(song,request))return true;
 const information=boundLabels.get(song)?.information;
 // For a Spotify request, a dash theme description is informational (as in
 // the shared title gate), never an edition.
 const spotify=request.recordingProvider==='spotify';
 // A closing dash Douyin label is a description under every policy, as in
 // brackets.
 const theme=value=>typeof value!=='string'?value:spotify?stripThemeDescriptionSuffix(stripDouyinDashDescription(value)):stripDouyinDashDescription(value);
 // Only an ID-bound, clock-matched release can treat the caption as
 // translation. A title descriptor still has to pass below.
 const translated=spotify&&song.artistAliasEvidence&&qqIdentityRelease(song,request)&&bilingualRelease(song.album,request.album);
 const left=editionDetails(song.album,{album:true,information}),right=translated?left:editionDetails(request.album,{album:true});
 // A row admitted with language-marker album evidence compares its title
 // without that one bare marker (qqLanguageMarkerTitle).
 const a=editionDetails(theme(qqLanguageMarkerTitle(song,request)??song.title),{information}),b=editionDetails(theme(request.title));
 if(!left||!right||!a||!b)return false;
 const qualified=parts=>descriptorSet(parts.descriptors.filter(label=>request.explicit!==true||label!=='explicit'));
 // The same album. For a Spotify request this includes one live version's
 // release-level live marker and soundtrack label variants (sameIdentityAlbum).
 const sameAlbum=spotify?sameIdentityAlbum(song,request)
  :typeof song.album==='string'&&typeof request.album==='string'&&normalizedAlbum(song.album)===normalizedAlbum(request.album);
 return (sameAlbum||sameDescriptors(qualified(left),qualified(right)))
  &&(a.canonical===b.canonical||sameDescriptors(qualified(a),qualified(b)));
}
const compatible=(song,request)=>sameRecordingNames(song,request)&&recordingScore(song,request)>=0
 &&compatibleVersions(song,request)
 &&!(typeof song.explicit==='boolean'&&typeof request.explicit==='boolean'&&song.explicit!==request.explicit);
function bindSheetPermission(song,request) {
 if(boundLabels.has(song)&&request.explicit===true&&song.explicit!==false&&compatible(song,request))explicitSheets.add(song);
}
// A Spotify title with a dash theme description
// (`紅日 - 電視劇「他來自天堂」主題曲`) gets one recovery search without it,
// only after the unchanged search selects no QQ row. Every other title has
// no recovery search.
function themeRecoveryTitle(title,request) {
 if(request.recordingProvider!=='spotify')return null;
 const stripped=stripThemeDescriptionSuffix(title);
 return stripped&&stripped!==title&&stripped!==title.normalize('NFKC').trim()?stripped:null;
}
const lyricParam=(songId,qrc)=>({songId:Number(songId),crypt:1,qrc,lrc_t:0,qrc_t:0,roma:0,roma_t:0,trans:0,trans_t:0,needSingingAnnotations:false,type:1});
function checkedLyric(response,song,qrc) {
 if(!object(response))throw providerError();
 if(response.code===24001)return null;
 if(response.code!==0||!object(response.data))throw providerError();validateNames(response.data,song);
 if(response.data.qrc!==qrc||response.data.crypt!==1||typeof response.data.lyric!=='string')throw providerError();return response.data.lyric;
}
const detailRequest=value=>({module:'music.pf_song_detail_svr',method:'get_song_detail_yqq',param:{song_id:Number(value)}});
// Language evidence binds only to a fresh detail of this exact ID and MID.
function bindDetailLanguage(song,detail) {
 const raw=detail?.data?.track_info;
 if(detail?.code===0&&object(raw)&&id(raw.id)===song.id&&raw.mid===song.qqMID)languageEvidence.set(song,qqLanguageObservations(song.id,detail.data));
}
// The identity gates a marker row passed (passesMarkerGates: duration, ISRC,
// explicit flag, versions and album edition), checked again on its fresh
// detail with the marker the fresh title carries. A fresh detail that cannot
// be read, or whose title and album no longer form a marker candidate, leaves
// the row unverified, which refutes it too. So does a fresh detail that names
// another identity than the one admitted: another set of performer IDs (the
// performers the artist gate accepted), another album ID or MID (the album
// whose track list proved the row unique) or another dialect (`粤语` read
// as `国语`).
const performerIDs=song=>JSON.stringify([...new Set(song.creditedArtistIDs)].sort());
function freshDetailRefutes(song,raw,request) {
 const fresh=metadata(raw,true)??metadata(raw,true,true),parsed=fresh&&languageMarkerCandidate(fresh,request);
 if(!parsed)return true;
 const admitted=languageMarkerCandidate(song,request),album=albumRefs.get(song),freshAlbum=albumRefs.get(fresh);
 if(!admitted||parsed.language!==admitted.language||!album||!freshAlbum||freshAlbum.id!==album.id||freshAlbum.mid!==album.mid
  ||performerIDs(fresh)!==performerIDs(song))return true;
 fresh.qqLanguageMarkerEvidence={version:1,sourceID:fresh.id,marker:parsed.marker};
 return spotifyGateFailure(fresh,request)!==null||!compatibleVersions(fresh,request);
}
// An unmarked row's fresh detail that names another album (ID, MID or name)
// than its search row, or another Mandarin or Cantonese title wording (the
// estimate's own title rule, provider-dialect.js titleLanguages), or that
// cannot be read.
function freshDetailDiffers(song,raw) {
 const fresh=metadata(raw,true)??metadata(raw,true,true),album=albumRefs.get(song),freshAlbum=fresh&&albumRefs.get(fresh);
 if(!album||!freshAlbum||freshAlbum.id!==album.id||freshAlbum.mid!==album.mid||normalizedAlbum(fresh.album)!==normalizedAlbum(song.album))return true;
 const dialects=titles=>JSON.stringify([...new Set(titles.flatMap(titleLanguages))].sort());
 return dialects([raw.name,raw.title,raw.subtitle,fresh.title])!==dialects([song.title]);
}
async function lyricPayload(song,qrc,context) {
 // For a Spotify request, a row found without a fresh detail (the legacy
 // search) reads its detail in the same request as its first sheet, as
 // readSongAndLyric does. A failed batch, or a failed lyric subresponse in a
 // successful batch, falls back to the standalone sheet request below, so it
 // never costs the row its word timing. Every other
 // request (Apple Music) sends exactly the requests it always did.
 if(qrc===1&&context.recordingProvider==='spotify'&&!languageEvidence.has(song)) {
  let batch=null;
  try {
   batch=await requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,{comm,details:detailRequest(song.id),
    lyric:{module:'music.musichallSong.PlayLyricInfo',method:'GetPlayLyricInfo',param:lyricParam(song.id,1)}},context);
  }catch(error){if(error.name==='AbortError'||context.signal?.aborted)throw error;}
  if(batch) {
   // The detail binds whether or not the lyric subresponse came back.
   bindDetailLanguage(song,batch.details);
   bindLegacyPrimary(song,batch.details);
   // A row admitted by its language marker from stale search metadata is
   // accepted only while this fresh exact-ID detail passes the same identity
   // gates, checked before any sheet is accepted or requested again. A detail
   // the batch cannot bind keeps the fallback below, with no label.
   if(song.qqLanguageMarkerEvidence&&languageEvidence.has(song)&&freshDetailRefutes(song,batch.details.data.track_info,context))throw mismatch();
   // A missing or failed lyric subresponse (`code 2001`, a malformed answer)
   // falls back to main's standalone sheet request below, inside the same
   // deadline. A sheet that names another song is a refusal and stays final.
   if(object(batch.lyric)) {
    try{return checkedLyric(batch.lyric,song,1);}
    catch(error){if(error.code==='recording_mismatch')throw error;}
   }
   // An unmarked row was admitted on its search metadata. When its fresh
   // detail disagrees with that row (freshDetailDiffers), the standalone sheet
   // is still read, but the detail's label is withheld: the entry stays, with
   // no record, so the sheet carries the label-free record (clean) and the
   // batch is not sent again.
   if(!song.qqLanguageMarkerEvidence&&languageEvidence.get(song)&&freshDetailDiffers(song,batch.details.data.track_info))languageEvidence.set(song,undefined);
   cancelled(context.signal);
  }
 }
 return checkedLyric(await service('music.musichallSong.PlayLyricInfo','GetPlayLyricInfo',lyricParam(song.id,qrc),context),song,qrc);
}
// QQ language-marker admission (recording-match.js qqLanguageMarkerTitle).
// For a row languageMarkerCandidate accepts, read its album's track list once
// per album (one batched request, inside the provider's own deadline) and
// admit the row only when no other track on that album has the same title
// stem, marked or unmarked (albumTrackStems: `红日-国语版` and `红日：国语版`
// share the stem `红日`). An unreadable, partial or oversized list admits
// nothing. Album results are kept in the search state, so a detail re-read of
// the same row (identity recovery) is admitted without a second request.
// Only a row that would pass every gate that reads no names (duration, ISRC,
// explicit flag, versions and album edition, its title read without the
// marker) is worth an album read, and that read is optional work bounded by
// MARKER_ALBUM_TIMEOUT_MS and QQ's optional-work margin: a stalled album list
// admits nothing. The proof never holds back unmarked work: a read in flight
// is kept in the search state, so a later admission waits on the same read,
// and while it is pending the caller's `whileReading` starts that work (the
// legacy search on the Smartbox route, the unmarked selection on the legacy
// route). `until` stops the wait without stopping the read; the admission
// then returns false and admits nothing yet.
const MARKER_ALBUM_TRACKS=100,MARKER_ALBUMS=4,MARKER_ALBUM_TIMEOUT_MS=1200;
function passesMarkerGates(song,request) {
 const parsed=languageMarkerCandidate(song,request);if(!parsed)return false;
 song.qqLanguageMarkerEvidence={version:1,sourceID:song.id,marker:parsed.marker};
 try{return spotifyGateFailure(song,request)===null&&compatibleVersions(song,request);}
 finally{delete song.qqLanguageMarkerEvidence;}
}
async function admitLanguageMarkers(records,request,context,state,{whileReading,until}={}) {
 const pending=[...records.values()].filter(song=>song.qqLanguageMarkerEvidence===undefined&&albumRefs.has(song)&&passesMarkerGates(song,request));
 if(!pending.length)return true;
 const albums=state.markerAlbums??=new Map();
 const unread=[...new Set(pending.map(song=>albumRefs.get(song).mid))].filter(value=>!albums.has(value));
 for(const value of unread.slice(MARKER_ALBUMS))albums.set(value,null);
 const reading=unread.slice(0,MARKER_ALBUMS);
 if(reading.length) {
  const payload={comm};
  reading.forEach((value,index)=>{payload[`album_${index}`]={module:'music.musichallAlbum.AlbumSongList',method:'GetAlbumSongList',
   param:{albumMid:value,albumID:0,begin:0,num:MARKER_ALBUM_TRACKS,order:2}};});
  // The album request is sent first; the unmarked work follows beside it.
  const albumRead=optionalIdentityWork(context,child=>requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,payload,child),{limitMS:MARKER_ALBUM_TIMEOUT_MS})
   .catch(error=>{if(error.name==='AbortError'||context.signal?.aborted)throw error;return null;});
  // A settled read is stored as its tracks (null: unreadable or stopped).
  reading.forEach((value,index)=>{
   const tracks=albumRead.then(batch=>albumTracks(batch?.[`album_${index}`],value));
   albums.set(value,tracks);tracks.then(result=>albums.set(value,result),()=>albums.set(value,null));
  });
 }
 const reads=[...new Set(pending.map(song=>albums.get(albumRefs.get(song).mid)))].filter(value=>value instanceof Promise);
 if(reads.length) {
  whileReading?.();
  const read=Promise.all(reads).then(()=>true),stop=until?.();
  if(stop&&!await Promise.race([read,stop.then(()=>false)]))return false;
  await read;
 }
 for(const song of pending) {
  const tracks=await albums.get(albumRefs.get(song).mid),parsed=languageMarkerCandidate(song,request);
  if(!tracks||!parsed||!tracks.some(track=>track.id===song.id))continue;
  const stem=titleStem(parsed.title);
  if(!stem||tracks.some(track=>track.id!==song.id&&track.stems.includes(stem)))continue;
  song.qqLanguageMarkerEvidence={version:1,sourceID:song.id,marker:parsed.marker};
 }
 return true;
}
function albumTracks(response,albumMID) {
 const data=response?.data;
 if(response?.code!==0||!object(data)||data.albumMid!==albumMID||!Array.isArray(data.songList)||data.songList.length>MARKER_ALBUM_TRACKS
  ||!Number.isSafeInteger(data.totalNum)||data.totalNum!==data.songList.length)return null;
 const tracks=[];
 for(const entry of data.songList) {
  const info=entry?.songInfo;
  if(!object(info)||!id(info.id)||!mid(info.mid)||!scalar(info.name,1000)||info.title!==undefined&&info.title!==''&&!scalar(info.title,1000))return null;
  tracks.push({id:id(info.id),stems:[...new Set([info.name,info.title].filter(value=>scalar(value,1000)).flatMap(albumTrackStems))]});
 }
 return tracks;
}
// Rows for which QQ answered "no lyric" (code 24001) to both sheet requests.
// An empty sheet under code 0 is not absence.
const absentSheets=new WeakSet();
// `context.prefetchedOnly` reads only a sheet already fetched with the
// Smartbox batch and makes no request.
async function fetchLyrics(song,context,initialResponse,sourceOnly=false) {
 let qrcAbsent=false;
 try {
  if(initialResponse===undefined&&context.prefetchedOnly)return undefined;
  const hex=initialResponse===undefined?await lyricPayload(song,1,context):checkedLyric(initialResponse,song,1);
  qrcAbsent=hex===null;
  if(hex) {
   const raw=decryptQRC(hex),body=qrcBody(raw),labels=body===null?[]:validateHeaders(body,song,context,sourceOnly);
   const parsed=parseQRC(raw,{songId:song.id,duration:song.duration,durationResolution:1});
   if(parsed){const result=clean({...parsed,providerLyricLabels:labels},song);if(result?.lines.length)return result;}
  }
 }catch(error){if(error.name==='AbortError'||context.signal?.aborted||error.code==='recording_mismatch')throw error;}
 if(context.prefetchedOnly)return undefined;
 cancelled(context.signal);const hex=await lyricPayload(song,0,context);if(!hex){if(qrcAbsent&&hex===null)absentSheets.add(song);return null;}
 let raw;try{raw=decryptQRC(hex);}catch{throw providerError();}const labels=validateHeaders(raw,song,context,sourceOnly),lines=parseLRC(raw);
 if(lines.length>250||lines.some(l=>!scalar(l.text,2000)||l.timestamp!==null&&(!Number.isFinite(l.timestamp)||l.timestamp<0||l.timestamp>song.duration)))throw mismatch();
 const result=clean({source:'qq',songId:song.id,lines,providerLyricLabels:labels},song);return result?.lines.length?result:null;
}
async function discover(query,context) {
 if(!scalar(query,1000))throw providerError();const url=new URL('/soso/fcgi-bin/client_search_cp',legacySearchOrigin);
 // This legacy route returns an empty success for n=100; its verified page
 // size is 30. Keep every returned best candidate inside the bounded page.
 for(const [key,value] of Object.entries({w:simplifyRecordingScript(query,{preserveOtherCJK:true}),format:'json',n:30,p:1}))url.searchParams.set(key,value);
 const data=await requestJSON(url,undefined,context),rows=data.data?.song?.list;
 if(!Array.isArray(rows)||rows.length>100)throw providerError();const songs=new Map();
 for(const row of rows){const song=metadata(row);if(!song)continue;const old=songs.get(song.id);if(old&&JSON.stringify(old)!==JSON.stringify(song))throw mismatch();songs.set(song.id,song);}
 return [...songs.values()];
}
// Smartbox suggestions for `query`, by ID. A hint names its singer only as
// display text, and QQ sends an empty one for an item with no singer (a long
// audio item such as `《吻别》张学友：我的世界开始下雪…`). Main's route ends at
// such a hint with a provider failure and searches the legacy list instead,
// and it still does. The answer's hints, every one of them complete
// otherwise, are kept in `state.deferred`: they are read only when the legacy
// search fails or stalls (searchTitleRecords), never while it answers in time.
async function smartboxHints(query,context,state) {
 const url=new URL('/splcloud/fcgi-bin/smartbox_new.fcg',smartboxOrigin);
 for(const [key,value] of Object.entries({format:'json',is_xml:0,key:simplifyRecordingScript(query,{preserveOtherCJK:true})}))url.searchParams.set(key,value);
 const data=await requestJSON(url,undefined,context),group=data.data?.song;
 if(!object(group)||!Number.isSafeInteger(group.count)||!Array.isArray(group.itemlist)
  ||group.count!==group.itemlist.length||group.count>10)throw providerError();
 const hints=new Map();let unnamed=false;
 for(const hint of group.itemlist) {
  const value=id(hint?.id);
  if(!value||id(hint.docid)!==value||!mid(hint.mid)||!scalar(hint.name,1000)||hint.singer!==''&&!scalar(hint.singer,2048))throw providerError();
  // A MID conflict at or after an unnamed hint: main fails at the unnamed
  // hint before it compares MIDs, without marking the search unresolved, so
  // this stays its Smartbox provider failure and nothing is deferred.
  const previous=hints.get(value);if(previous&&previous.mid!==hint.mid){if(unnamed||hint.singer==='')throw providerError();state.unresolved=true;throw mismatch();}
  unnamed||=hint.singer==='';hints.set(value,hint);
 }
 // Suggestions are a bounded discovery set, not an exhaustive catalog claim.
 // Every ID is hydrated; their flat title/singer hints never enter admission.
 // An ID an earlier search excluded (state.excluded, carried into the
 // recovery search) stays excluded.
 for(const value of [...hints.keys()])if(state.excluded.has(value))hints.delete(value);
 if(unnamed){if(hints.size)state.deferred=hints;throw providerError();}
 return hints;
}
// Smartbox, then one batched detail and sheet read of every hint. `hints`,
// when given, are the deferred hints of an earlier Smartbox answer, and
// Smartbox is not asked again.
async function fastDiscover(query,request,context,records,responses,state,hints) {
 hints??=await smartboxHints(query,context,state);
 if(!hints.size)return;
 const payload={comm};
 for(const value of hints.keys()) {
  payload[`details_${value}`]={module:'music.pf_song_detail_svr',method:'get_song_detail_yqq',param:{song_id:Number(value)}};
  payload[`lyric_${value}`]={module:'music.musichallSong.PlayLyricInfo',method:'GetPlayLyricInfo',param:lyricParam(value,1)};
 }
 const batch=await requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,payload,context);
 for(const [value,hint] of hints) {
  const detail=batch[`details_${value}`],raw=detail?.data?.track_info;
  if(detail?.code!==0||!object(raw)||id(raw.id)!==value||raw.mid!==hint.mid){state.unresolved=true;continue;}
  const song=metadata(raw,true),core=song??metadata(raw,true,true);
  if(!core){
   // ID and MID above are fresh exact echoes. A valid source interval outside
   // the unchanged recording bound independently excludes an unusable title;
   // potentially eligible or malformed intervals must remain unresolved.
   if(Number.isSafeInteger(raw.interval)&&raw.interval>0&&raw.interval<=7200&&Math.abs(raw.interval-request.duration)>3){state.excluded.add(value);continue;}
   state.unresolved=true;continue;
  }
  languageEvidence.set(core,qqLanguageObservations(core.id,detail.data));
  records.set(value,core);
  if(!song&&compatible(core,request))state.unresolved=true;
  responses.set(value,batch[`lyric_${value}`]??null);
 }
}
const HYDRATE_WORKERS=3;
// All best metadata ties are checked by three workers. Proven text/cue conflict
// cancels peer requests immediately; caller cancellation owns the same scope.
async function hydrate(songs,context,responses=new Map(),failures=new Map()) {
 const controller=new AbortController(),relay=()=>controller.abort();
 context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
 let next=0,failure=null,signature=null,rejectFailure;
 const failed=new Promise((_,reject)=>{rejectFailure=reject;});
 try {
  const workers=Array.from({length:Math.min(HYDRATE_WORKERS,songs.length)},async()=>{
   while(next<songs.length&&!failure) {
    const song=songs[next++];
    try {
     cancelled(controller.signal);if(failures.has(song.id))throw failures.get(song.id);
     song.lyricsData??=await fetchLyrics(song,{...context,signal:controller.signal},responses.get(song.id));if(!song.lyricsData?.lines.length)throw mismatch();
     const current=JSON.stringify(song.lyricsData.lines.map(l=>[l.text,l.timestamp??null,l.vocalTiming??null]));
     if(signature!==null&&signature!==current)throw mismatch();signature=current;
    }catch(error){if(!failure){failure=error;if(error.name!=='AbortError')failures.set(song.id,error);rejectFailure(error);controller.abort();}}
   }
  });
  // The provider transport may ignore abort. Its caught worker remains safe,
  // while the proved failure is returned without waiting on that peer.
  await Promise.race([Promise.all(workers),failed]);
 }finally{context.signal?.removeEventListener('abort',relay);}
}
const readIdentities=(context,state)=>{
 if(!state.identities){state.identities=Promise.resolve().then(()=>context.resolveArtistIdentities({signal:context.signal}));state.identities.catch(()=>{});}
 return state.identities;
};
// Release matches only identity evidence could admit.
const identityCandidates=(records,request)=>[...records.values()].filter(song=>!compatible(song,request)
 &&qqIdentityRelease(song,request)
 &&recordingScore({...song,artistAliasEvidence:undefined,creditedArtistNames:request.creditedArtistNames},request)>=0);
// An incomplete App Remote credit with an observed ID, whose Smartbox rows
// include no compatible row but some identity candidate.
const observedIdentitySearch=(records,request,context)=>request.recordingProvider==='spotify'&&!!request.creditedArtistIDs
 &&request.creditedArtistsComplete===false&&typeof context.resolveArtistIdentities==='function'
 &&![...records.values()].some(song=>compatible(song,request))&&identityCandidates(records,request).length>0;
// Returns the rows that gained identity evidence.
async function recoverArtistIdentities(records,request,context,state,{always=false}={}) {
 if(request.recordingProvider!=='spotify'||!request.creditedArtistIDs||typeof context.resolveArtistIdentities!=='function')return [];
 // An App Remote ID rescues a differently credited release only, and its
 // identity work is optional: it runs only inside optionalIdentityWork
 // (`always`). Every other App Remote caller, including a cached source hint
 // (getRecording), proceeds exactly as without the ID.
 if(!always&&request.creditedArtistsComplete===false)return [];
 const candidates=identityCandidates(records,request);
 if(!candidates.length)return [];
 const read=async()=>{
  try{return await readIdentities(context,state);}
  catch(error){cancelled(context.signal);if(error.name==='AbortError')throw error;return null;}
  finally{cancelled(context.signal);}
 };
 // For an App Remote credit the identity comes first: none, or a failed read,
 // makes no detail request, as without the ID. Custom mode keeps its order:
 // fresh details can correct a candidate's credit whatever the identity says.
 const appRemote=request.creditedArtistsComplete===false;
 let identities=appRemote?await read():undefined;
 if(appRemote&&(!Array.isArray(identities)||!identities.length))return [];
 const pending=candidates.filter(song=>!boundLabels.has(song));
 if(pending.length) {
  const payload={comm};
  for(const song of pending)payload[`details_${song.id}`]={module:'music.pf_song_detail_svr',method:'get_song_detail_yqq',param:{song_id:Number(song.id)}};
  const batch=await requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,payload,context);
  for(const previous of pending) {
   const detail=batch[`details_${previous.id}`],raw=detail?.data?.track_info;
   if(detail?.code!==0||!object(raw)||id(raw.id)!==previous.id||raw.mid!==previous.qqMID)throw mismatch();
   const song=metadata(raw,true);
   if(!song)throw mismatch();
   languageEvidence.set(song,qqLanguageObservations(song.id,detail.data));records.set(song.id,song);
  }
  cancelled(context.signal);
  // Fresh detail rows replace the rows the marker check admitted; the album
  // results are kept in the state, so this reads nothing new.
  if(state.markerAlbums)await admitLanguageMarkers(records,request,context,state);
 }
 if(!appRemote){identities=await read();if(identities===null)return [];}
 const admitted=[];
 for(const previous of candidates) {
  const song=records.get(previous.id);
  const performers=song.creditedArtistNames.map((name,index)=>({id:song.creditedArtistIDs[index],mid:song.creditedArtistMIDs[index],name}));
  const evidence=buildArtistIdentityEvidence(song,performers,request,new Map(),identities);
  if(evidence){song.artistAliasEvidence=evidence;admitted.push(song);}
 }
 return admitted;
}
// For an incomplete App Remote credit, identity evidence is optional work:
// the identity wait, detail requests for its candidates and their sheets.
// It ends this long before QQ's own deadline, so slow optional work still
// answers as QQ would without the ID.
const OPTIONAL_IDENTITY_MARGIN_MS=250;
// Optional work started inside another optional scope (a theme recovery, a
// deferred rerun) sees that scope's end as `optionalEndsAtMS`, and its own
// cutoffs (its scope's end, a legacy margin) come NESTED_RELEASE_MS before
// it. Only the enclosing scope's timer fires at the shared cutoff, so a row
// found inside is released (microtasks only) before that timer stops it.
const NESTED_RELEASE_MS=50;
const optionalEndsAt=context=>Math.min(Number.isFinite(context.providerDeadlineAtMS)?context.providerDeadlineAtMS-OPTIONAL_IDENTITY_MARGIN_MS:Infinity,
 Number.isFinite(context.optionalEndsAtMS)?context.optionalEndsAtMS-NESTED_RELEASE_MS:Infinity);
const optionalTimeSpent=context=>optionalEndsAt(context)<=Date.now();
// `limitMS` bounds the work further (the album read of marker admission).
async function optionalIdentityWork(context,work,{limitMS=Infinity}={}) {
 cancelled(context.signal);
 // Time already spent: the work does not start.
 if(optionalTimeSpent(context))return null;
 const controller=new AbortController(),relay=()=>controller.abort(context.signal.reason);
 context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
 let timer;
 const endsAt=Math.min(optionalEndsAt(context),Date.now()+limitMS);
 const expired=new Promise(resolve=>{
  if(!Number.isFinite(endsAt))return;
  timer=setTimeout(()=>{controller.abort();resolve(null);},Math.max(0,endsAt-Date.now()));
 });
 try{return await Promise.race([work({...context,signal:controller.signal,optionalEndsAtMS:endsAt}),expired]);}
 catch(error){if(context.signal?.aborted||!controller.signal.aborted)throw error;return null;}
 finally{clearTimeout(timer);controller.abort();context.signal?.removeEventListener('abort',relay);}
}
// Selects among the rows the identity admits, or returns null. Before the
// legacy rows exist (`early`), only a sheet already fetched with the
// Smartbox batch may win, and only with complete usable measured timing under
// the rule Spotify's own selection applies. Without the legacy rows (`early`,
// or `soloOnly` after the legacy search failed) a row that adds performers
// never wins: the missing rows may hold the request's performers alone.
// Evidence that selected nothing, or whose work was stopped, is removed so it
// admits nothing elsewhere.
async function identitySelection(records,request,context,state,responses,failures,{early=false,soloOnly=false}={}) {
 const aborted=error=>error.name==='AbortError'||context.signal?.aborted;
 let admitted=[],selected=null;
 const strip=()=>{for(const song of admitted)delete song.artistAliasEvidence;};
 context.signal?.addEventListener('abort',strip,{once:true});
 try {
  try{admitted=await recoverArtistIdentities(records,request,context,state,{always:true});}
  catch(error){if(aborted(error))throw error;return null;}
  if(!admitted.length){
   // Only a completed, unambiguous search may nominate a duet for a
   // catalog check. A fresh search must still bind the credit and sheet.
   if(!early&&!soloOnly&&!state.refused&&!state.unresolved&&(context.onUnmatchedDuet||context.onAlternateReleases)
     &&![...records.values()].some(song=>compatible(song,request))){
    context.onAlternateReleases?.([...records.values()]);
    const rows=identityCandidates(records,request);
    if(rows.length===1&&rows[0].creditedArtistNames?.length===2)context.onUnmatchedDuet?.(rows[0]);
   }
   return null;
  }
  // A row with the request's performers alone (admitted here, or compatible
  // without identity evidence, even one QQ has no sheet for) keeps every row
  // that adds performers out.
  const solo=[...records.values()].some(song=>!addsPerformers(song)&&compatible(song,request));
  const candidates=early||soloOnly||solo?admitted.filter(song=>!addsPerformers(song)):admitted;
  if(!candidates.length)return null;
  const pool=new Map(candidates.map(song=>[song.id,song]));
  try {
   // Early hydration starts from a copy of the refusals already known (this
   // search's and the first search's, carried into recovery), so an ID
   // refused before stays refused whichever answer arrives first; the copy
   // keeps its own "no prefetched sheet yet" misses out of the shared map.
   const found=early
    ?await selectRecording(pool,request,{...context,prefetchedOnly:true},responses,new Map(failures),{state})
    :await selectRecording(pool,request,context,responses,failures,{state});
   if(found&&(!early||!needsTimingDiscovery(qualifyLyricTiming({song:found,lyrics:found.lyricsData,target:request}))))selected=found;
  }catch(error){if(aborted(error))throw error;}
  return selected;
 }finally{context.signal?.removeEventListener('abort',strip);if(!selected)strip();}
}
// A legacy row never replaces what is already known of its ID: this search's
// rows, or the fresh detail an earlier search read (state.fresh, carried into
// the recovery search), so a stale legacy echo cannot undo a fresh refusal.
function mergeLegacy(records,songs,state,failures) {
 for(const song of songs) {
  if(state.excluded.has(song.id))continue;
  const fresh=records.has(song.id)?null:state.fresh?.get(song.id);
  if(fresh)records.set(song.id,fresh);
  const known=records.get(song.id);
  if(known){if(known.qqMID!==song.qqMID)failures.set(song.id,mismatch());}
  else records.set(song.id,song);
 }
}
// Smartbox found only rows that identity evidence could admit. The legacy
// search and the identity read run together and the first usable result
// wins: an exact legacy row never waits for the identity, and a stalled
// legacy search never holds back an admitted word-timed Smartbox row. When
// the identity admits nothing, the result is the one without the ID,
// including a legacy outage.
async function searchWithObservedIdentity(records,request,context,responses,failures,state,query,early) {
 // The legacy search and QQ's wait on the identity are this function's own
 // work: both stop when QQ answers. The acquisition owns the identity lookup.
 const controller=new AbortController(),relay=()=>controller.abort(context.signal.reason);
 context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
 try{return await observedIdentityResult(records,request,context,responses,failures,state,query,controller.signal,early);}
 finally{controller.abort();context.signal?.removeEventListener('abort',relay);}
}
async function observedIdentityResult(records,request,context,responses,failures,state,query,scope,early) {
 const aborted=error=>error.name==='AbortError'||context.signal?.aborted;
 // The legacy search the Smartbox route already started, if any.
 const legacy=early??discover(query,{...context,signal:scope}).then(songs=>({songs}),error=>({songs:[],error}));
 // First read on this path, so later reads share this scoped wait. With the
 // optional time already spent no read starts: byIdentity answers null.
 const identity=optionalTimeSpent(context)?new Promise(()=>{})
  :readIdentities({...context,signal:scope},state).then(()=>'identity',()=>'identity');
 const byIdentity=options=>optionalIdentityWork(context,child=>identitySelection(records,request,child,state,responses,failures,options));
 if(await Promise.race([legacy.then(()=>'legacy'),identity])==='identity'){const selected=await byIdentity({early:true});if(selected)return selected;}
 const {songs,error:legacyError}=await legacy;
 if(legacyError&&!aborted(legacyError)&&legacyError instanceof RecordingMismatchError)state.refused=true;
 if(legacyError&&(aborted(legacyError)||legacyError instanceof RecordingMismatchError))throw legacyError;
 mergeLegacy(records,songs,state,failures);
 await admitLanguageMarkers(records,request,context,state,{whileReading:()=>{if(!state.unresolved)selectBeside(records,request,context,responses,failures,state);}});
 let exactError;
 const exact=[...records.values()].filter(song=>compatible(song,request));
 if(exact.length) {
  try{const selected=await selectRecording(records,request,context,responses,failures,{state});if(selected)return selected;}
  catch(error){if(aborted(error))throw error;exactError=error;}
  // Only a single exact row QQ confirmed has no sheet (24001 to both sheet
  // requests) falls through to identity evidence. A rejected or conflicting
  // sheet, a provider error, or tied exact rows fail as without the ID.
  if(exact.length!==1||!absentSheets.has(exact[0]))throw exactError??mismatch();
 }
 const selected=await byIdentity({soloOnly:!!legacyError});if(selected)return selected;
 throw legacyError??exactError??mismatch();
}
// A row the incomplete App Remote credit admits only with performers it does
// not name (identity evidence with an `additional` performer) is a candidate
// only when no other row is admitted, as before that rule: a solo row
// outranks a duet on the same album whatever their IDs or sheets.
const addsPerformers=song=>!!song.artistAliasEvidence?.catalog?.duet||song.artistAliasEvidence?.performers?.some(performer=>performer.rule==='additional')===true;
// A search that ranks any row (`state.refused`) has found its candidates: a
// later mismatch is a refusal of them, never a discovery miss.
// The rows selectRecording hydrates: the best-scored compatible rows.
function bestRecordings(records,request) {
 let ranked=[...records.values()].filter(s=>compatible(s,request)).map(song=>({song,score:recordingScore(song,request)})).sort((a,b)=>b.score-a.score);
 if(ranked.some(({song})=>!addsPerformers(song)))ranked=ranked.filter(({song})=>!addsPerformers(song));
 return ranked.filter(s=>Math.abs(s.score-ranked[0].score)<1e-9).map(s=>s.song);
}
// Optional marker proof never holds back an eligible unmarked result. While a
// marker album list is read, the selection the search would make without it
// (every tied row, under hydrate's three workers) runs beside it
// (state.beside), and the next selection takes it over:
// - the proof leaves the best rows as they were: its result;
// - the proof changes them: the unmarked selection is never stopped. Once it
//   has found a row (waiting for it if it is still running), the new rows are
//   selected only inside QQ's optional-work margin, with the sheets it read,
//   otherwise that row is the answer, as when the proof does not answer in
//   time. The proof never stops or repeats its reads, and only one
//   selection reads at a time (at most three reads at once);
// - the unmarked selection found nothing or failed: the new rows are
//   selected (rows it hydrated keep their sheets).
function selectBeside(records,request,context,responses,failures,state) {
 const best=bestRecordings(records,request);
 if(!best.length||state.beside)return;
 const controller=new AbortController(),relay=()=>controller.abort();
 context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
 const beside={best,controller,found:undefined};
 beside.work=selectRecording(records,request,{...context,signal:controller.signal},responses,failures);
 beside.work.then(song=>{beside.found=song;},()=>{beside.found=null;}).finally(()=>context.signal?.removeEventListener('abort',relay));
 state.beside=beside;
}
const sameRows=(a,b)=>a.length===b.length&&a.every((song,index)=>song===b[index]);
async function selectRecording(records,request,context,responses,failures,{measured=false,state}={}) {
 const best=bestRecordings(records,request),beside=state?.beside;
 if(beside) {
  state.beside=undefined;
  if(best.length)state.refused=true;
  if(sameRows(beside.best,best))return beside.work;
  const found=beside.found!==undefined?beside.found:await beside.work.catch(()=>null);
  cancelled(context.signal);
  if(found) {
   const selected=await optionalIdentityWork(context,child=>selectRecording(records,request,child,responses,failures,{state}));
   return selected??found;
  }
 }
 if(!best.length)return null;
 if(state)state.refused=true;
 for(const song of best)bindSheetPermission(song,request);
 await hydrate(best,{...context,artist:request.artist,title:request.title},responses,failures);
 const selected=findRecording(best,request);
 return measured&&!best.every(s=>s.lyricsData?.lines.some(l=>l.vocalTiming))?null:selected;
}
async function readSongAndLyric(value,context) {
 const batch=await requestJSON(`${musicuOrigin}/cgi-bin/musicu.fcg`,{comm,
  details:{module:'music.pf_song_detail_svr',method:'get_song_detail_yqq',param:{song_id:Number(value)}},
  lyric:{module:'music.musichallSong.PlayLyricInfo',method:'GetPlayLyricInfo',param:lyricParam(value,1)}},context);
 const response=batch.details;
 if(!object(response)||response.code!==0||!object(response.data))throw providerError();
 return {song:metadata(response.data.track_info,true),detail:response.data,lyric:batch.lyric??null};
}
// One QQ search for `queryTitle`: Smartbox, then the legacy search, with every
// admission gate. Returns the selected row, null when QQ found no row, or
// throws a mismatch.
// What a search learns per ID (fresh details in `state.fresh`, refused IDs in
// `state.failed`, `state.excluded`) is kept in its state, so the recovery
// search starts from it.
// `rerun` reads a deferred Smartbox answer again (searchTitleRecords).
async function searchTitleRoute(queryTitle,request,context,state,rerun) {
 const records=new Map(),responses=new Map(),failures=new Map(state.failed??[]),early={};
 try{return await searchTitleRecords(queryTitle,request,context,state,records,responses,failures,early,rerun);}
 finally {
  early.stop?.();early.deferred?.stop();state.beside?.controller.abort();state.beside=undefined;
  for(const song of records.values())if(boundLabels.has(song))state.fresh?.set(song.id,song);
  for(const [value,error] of failures)state.failed?.set(value,error);
 }
}
// What a search has learned per ID so far, as searchTitleRoute stores it in
// its state when it ends: fresh details, refused and excluded IDs, and the
// albums whose track lists it has read.
function learned(state,records=new Map(),failures=new Map()) {
 const fresh=new Map(state.fresh);for(const song of records.values())if(boundLabels.has(song))fresh.set(song.id,song);
 return {excluded:new Set(state.excluded),fresh,failed:new Map([...state.failed,...failures]),albums:new Set(state.markerAlbums?.keys()??[])};
}
const sameKeys=(a,b)=>a.size===b.size&&[...a.keys()].every(value=>b.has(value));
const sameLearned=(a,b)=>sameKeys(a.excluded,b.excluded)&&sameKeys(a.failed,b.failed)&&sameKeys(a.albums,b.albums)
 &&a.fresh.size===b.fresh.size&&[...a.fresh].every(([value,song])=>b.fresh.get(value)===song);
// The theme recovery's search state, from what the first search learned:
// its fresh details win over a stale legacy echo, an ID it excluded or
// refused stays so, and album track lists it read are reused.
const recoveryState=(facts,markerAlbums)=>({unresolved:false,excluded:new Set(facts.excluded),fresh:new Map(facts.fresh),failed:new Map(facts.failed),
 ...(markerAlbums?{markerAlbums}:{})});
// The first search's rows that could still be selected or refused without
// the legacy rows: a compatible row, or a row identity evidence could admit.
const holdsCandidates=(records,request,context)=>[...records.values()].some(song=>compatible(song,request))
 ||request.recordingProvider==='spotify'&&!!request.creditedArtistIDs&&typeof context.resolveArtistIdentities==='function'
  &&identityCandidates(records,request).length>0;
// A slow legacy search, when only its rows stand between a search and work
// that could answer without them: the theme recovery of a first search that
// holds nothing it could select or refuse (searchSong), a deferred Smartbox
// answer (searchTitleRecords), or both. The legacy answer keeps its
// precedence whenever it comes in time: rows (the search then continues as
// before, and its selection or refusal is final), or a refusal of
// conflicting duplicate rows. But:
// - a legacy search that fails (an HTTP or transport error, a malformed
//   answer) found no row and refused none: it is a discovery miss;
// - one that has not answered LEGACY_HEDGE_MS after it was sent has that
//   work started beside it (hedge.start), from what the search has learned so
//   far;
// - one that has still not answered at QQ's optional-work margin (earlier
//   inside an enclosing optional scope, optionalEndsAt), once any of that
//   work has selected a row, is a discovery miss too: it cannot answer in
//   time for its rows to be selected or refused.
// Returns the legacy result ({songs} or {error}) or {miss:true}.
const LEGACY_HEDGE_MS=1000;
// Work started beside a slow legacy search (legacyOrHedge): its own
// cancellation scope inside QQ's optional-work margin, and the facts it
// started from.
function besideLegacy(context,run) {
 const hedge={result:null,found:null,facts:null,legacyFailure:null,stop:()=>{}};
 hedge.start=facts=>{
  if(hedge.result)return;
  const controller=new AbortController(),relay=()=>controller.abort();
  context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
  hedge.facts=facts;hedge.stop=()=>{controller.abort();context.signal?.removeEventListener('abort',relay);};
  hedge.result=optionalIdentityWork({...context,signal:controller.signal},child=>run(child,facts));
  hedge.found=hedge.result.then(song=>song??null,()=>null);
 };
 return hedge;
}
// `beside` lists each such work as [hedge, facts].
async function legacyOrHedge(early,beside,context) {
 let done=false;const timers=[];
 const after=ms=>new Promise(resolve=>{if(!done)timers.push(setTimeout(resolve,Math.max(0,ms)));});
 const answer=early.search.then(result=>{
  const error=result.error;
  if(!error||error.name==='AbortError'||context.signal?.aborted||error instanceof RecordingMismatchError)return result;
  for(const [hedge] of beside)hedge.legacyFailure=error;
  return {miss:true};
 });
 try {
  const settled=await Promise.race([answer,after(early.startedAt+LEGACY_HEDGE_MS-Date.now()).then(()=>null)]);
  if(settled)return settled;
  for(const [hedge,facts] of beside)hedge.start(facts());
  // The first row any of the work selects, or null once none has.
  const found=new Promise(resolve=>{let left=beside.length;for(const [hedge] of beside)hedge.found.then(song=>{if(song)resolve(song);else if(!--left)resolve(null);});});
  const cutoff=optionalEndsAt(context);
  const margin=Number.isFinite(cutoff)
   ?found.then(song=>song?after(cutoff-Date.now()).then(()=>({miss:true})):new Promise(()=>{}))
   :new Promise(()=>{});
  return await Promise.race([answer,margin]);
 }finally{done=true;timers.forEach(clearTimeout);}
}
// A deferred Smartbox answer whose hints include one with no singer
// (smartboxHints). Main's route searches the legacy list instead, and while
// that list answers in time, so does this one. When it fails or stalls
// (legacyOrHedge), the same search runs again beside it (`rerun`) on what it
// has learned so far, now with those hints, and with the legacy search taken
// as failed: it sends no legacy request, and every admission rule applies as
// when main's legacy search fails (see searchTitleRecords). Returns its row,
// or null when it selects nothing.
async function deferredAnswer(deferred,context) {
 if(!deferred.result)deferred.start(deferred.legacyFailure);
 const selected=await deferred.found;
 cancelled(context.signal);
 return selected;
}
async function searchTitleRecords(queryTitle,request,context,state,records,responses,failures,early,rerun) {
 const queryArtist=context.artistSearchNames?.join(' & ')??request.artist,query=`${queryArtist} ${searchTitle(queryTitle)}`;
 // A rerun takes the legacy search as failed and sends none (deferredAnswer).
 if(rerun)early.search=Promise.resolve({songs:[],error:rerun.legacyError});
 // On the Smartbox route the legacy search starts beside a marker album read
 // (`early`, stopped when the search ends), and that route waits on the read
 // only until the legacy search answers with rows; the legacy route then
 // waits on the same read beside the unmarked selection.
 const startLegacy=()=>{
  if(early.search)return;
  const controller=new AbortController(),relay=()=>controller.abort();
  context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();
  early.stop=()=>{controller.abort();context.signal?.removeEventListener('abort',relay);};
  early.startedAt=Date.now();
  early.search=discover(query,{...context,signal:controller.signal}).then(songs=>({songs}),error=>({songs:[],error}));
 };
 let observed=false;
 try {
  // Smartbox takes the title as given, but for a closing dash Douyin label:
  // it lists nothing for `可不可以 - 抖音热歌 张紫豪` (2026-12-12).
  await fastDiscover(`${stripDouyinDashDescription(queryTitle)} ${queryArtist}`,request,context,records,responses,state,rerun?.hints);
  const proven=await admitLanguageMarkers(records,request,context,state,{whileReading:startLegacy,
   until:()=>early.search.then(result=>result.error?new Promise(()=>{}):true)});
  observed=!state.unresolved&&observedIdentitySearch(records,request,context);
  // An unresolved batch ends in a mismatch after the legacy search, so it
  // reads no identity. With the album read still pending, the legacy route
  // selects from every row.
  if(!observed&&!state.unresolved&&proven) {
   await recoverArtistIdentities(records,request,context,state);
   const selected=await selectRecording(records,request,context,responses,failures,{measured:true,state});if(selected)return selected;
  }
 }catch(error){if(error.name==='AbortError'||context.signal?.aborted)throw error;observed=false;}
 cancelled(context.signal);
 if(observed)return searchWithObservedIdentity(records,request,context,responses,failures,state,query,early.search);
 let songs;
 // Work that may answer for a legacy search that fails or stalls
 // (legacyOrHedge):
 // - the recovery (state.hedge) of a first search that
 //   holds nothing it could select or refuse;
 // - a rerun of this search with its deferred Smartbox hints
 //   (deferredAnswer). A search with a deferred answer holds no row, so a
 //   theme title's first search with one has both: its rerun answers first,
 //   as its own search would with the legacy search failed, and when that
 //   selects nothing the search is a miss and searchSong takes the recovery.
 // Every other search waits as before.
 // `!state.refused` stays as holdsCandidates' defensive pair: a search ranks only compatible rows, which that already sees.
 const hedged=!!state.hedge&&!state.unresolved&&!state.refused&&!holdsCandidates(records,request,context);
 const deferred=!state.unresolved&&state.deferred;
 if(deferred)early.deferred=besideLegacy(context,(child,legacyError)=>searchTitleRoute(queryTitle,{...request,signal:child.signal},child,
  recoveryState(learned(state,records,failures),state.markerAlbums&&new Map(state.markerAlbums)),{hints:deferred,legacyError}));
 const beside=[...(hedged?[[state.hedge,()=>learned(state,records,failures)]]:[]),...(deferred?[[early.deferred,()=>providerError()]]:[])];
 // Conflicting duplicate legacy rows are a refusal too.
 try {
  if(beside.length)startLegacy();
  const result=beside.length?await legacyOrHedge(early,beside,context):early.search?await early.search:null;
  if(result?.miss) {
   const selected=deferred?await deferredAnswer(early.deferred,context):null;
   if(selected||hedged)return selected;
   throw early.deferred.legacyFailure??providerError();
  }
  // Legacy rows or a refusal in time: the rerun's answer is never used.
  if(deferred)early.deferred.stop();
  if(result?.error)throw result.error;
  songs=result?result.songs:await discover(query,context);
 }catch(error){if(error instanceof RecordingMismatchError)state.refused=true;throw error;}
 mergeLegacy(records,songs,state,failures);
 await admitLanguageMarkers(records,request,context,state,{whileReading:()=>{if(!state.unresolved)selectBeside(records,request,context,responses,failures,state);}});
 // A legacy subset cannot erase fresh version labels, missing potentially
 // eligible metadata, or a measured-sheet conflict from the fast discovery.
 if(state.unresolved)throw mismatch();if(!records.size)return null;
 if(request.creditedArtistsComplete===false&&![...records.values()].some(song=>compatible(song,request))) {
  // Only identity evidence could admit a row for this App Remote request.
  const selected=await optionalIdentityWork(context,child=>identitySelection(records,request,child,state,responses,failures));
  if(selected)return selected;throw mismatch();
 }
 await recoverArtistIdentities(records,request,context,state);
 const selected=await selectRecording(records,request,context,responses,failures,{state});if(!selected)throw mismatch();return selected;
}
export class QQMusicAPI extends BaseMusicAPI {
 constructor(){super('QQMusicAPI',['zh','yue','en','ja','ko','ru']);this.supportsVocalTiming=true;this.languageAgnosticDiscovery=true;}
 supportsLanguage(language){return typeof language==='string'&&/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language);}
 async searchSong(artist,title,context={}) {
  cancelled(context.signal);if(!scalar(artist,2048)||!scalar(title,1000)||!Number.isFinite(context.duration)||context.duration<=0||context.duration>7200)return null;
  const request={...context,artist,title};
  // A reviewed Spotify request reads its reviewed source by ID and searches
  // nothing; a source that no longer matches its review fails.
  const reviewedID=reviewedSpotifySourceID(request,'qq');
  // A reviewed request reads only its reviewed source, and fails closed when
  // the fresh read no longer matches the review.
  if(reviewedID){const {song,lyrics}=await this.getRecording(reviewedID,request);if(!reviewedSpotifySource(song,request))throw mismatch();song.lyricsData=lyrics;return song;}
  // QQ's queries for the request title are unchanged. Only when they select
  // no row, retry once without a dash theme description or with the linked
  // singer's search spelling, under the same gates and inside QQ's own deadline
  // (optionalIdentityWork). A recovery that finds nothing, fails or runs out
  // of time leaves the first search's answer. When the first search holds
  // nothing it could select or refuse, a failed legacy search is a discovery
  // miss, and a slow one has the recovery started beside it (legacyOrHedge).
  const state={unresolved:false,excluded:new Set(),fresh:new Map(),failed:new Map()};
  const theme=themeRecoveryTitle(title,request);
  // Native spelling changes only the query. Keep the original request for
  // ranking and exact-ID verification, including after a slow first search.
  const native=!theme&&!context.artistSearchNames&&typeof context.resolveArtistIdentities==='function'
   ?spotifyArtistLink(request)?.nativeName:null;
  const recoveryTitle=theme||(native?title:null);
  // The recovery search starts from what the first search learned per ID
  // (recoveryState). The identity is read through the acquisition's shared
  // lookup, as before.
  const recover=(child,facts,markerAlbums)=>searchTitleRoute(recoveryTitle,{...request,signal:child.signal},
   native?{...child,artistSearchNames:[native]}:child,recoveryState(facts,markerAlbums));
  // A recovery started beside a slow legacy search (legacyOrHedge) reads into
  // its own copy of the album results, so stopping it never leaves a stopped
  // read for another search.
  const hedge=recoveryTitle?besideLegacy(context,(child,facts)=>recover(child,facts,state.markerAlbums&&new Map(state.markerAlbums))):null;
  if(hedge)state.hedge=hedge;
  try {
   let first=null,firstError=null;
   try{first=await searchTitleRoute(title,request,context,state);if(first)return first;}
   catch(error) {
    if(error.name==='AbortError'||context.signal?.aborted||!(error instanceof RecordingMismatchError))throw error;
    // Only a pure discovery miss is searched again. A refusal (a row that
    // was ranked and then refused, a proven conflict, or unresolved metadata)
    // stays final.
    if(state.unresolved||state.refused)throw error;
    firstError=error;
   }
   if(!recoveryTitle){if(firstError)throw firstError;return null;}
   cancelled(context.signal);
   const facts=learned(state);
   let recovered=null;
   try {
    // The recovery that started beside a slow legacy search answers only
    // when the first search learned nothing more after it started. Otherwise
    // the recovery starts now, as it always did.
    if(hedge.result&&sameLearned(hedge.facts,facts))recovered=await hedge.result;
    else{hedge.stop();recovered=await optionalIdentityWork(context,child=>recover(child,facts,state.markerAlbums));}
   }catch(error){if(error.name==='AbortError'||context.signal?.aborted)throw error;}
   if(recovered)return recovered;
   // A recovery that finds nothing leaves the first answer, including a
   // failed legacy search.
   if(hedge.legacyFailure)throw hedge.legacyFailure;
   if(firstError)throw firstError;return null;
  }finally{hedge?.stop();}
 }
 async getLyrics(songId,context={}) {
  const value=id(songId),song=context.song;cancelled(context.signal);
  if(!value||song?.source!=='qq'||song.id!==value||!Number.isFinite(song.duration)||song.duration<=0||song.duration>7200)return null;
  if(context.artist!==undefined&&context.title!==undefined&&!compatible(song,context))throw mismatch();
  if(song.lyricsData) {
   // A cached private source object still cannot carry an explicit header
   // permission into a clean/unknown or otherwise different request.
   for(const label of song.lyricsData.providerLyricLabels??[]) {
    if(label.kind==='ti'&&!matchesSheetTitle(label.value.trim(),song,context)
     ||label.kind==='ar'&&!matchesArtistLabel(label.value.trim(),song,{header:true}))throw mismatch();
   }
   return song.lyricsData;
  }
  return fetchLyrics(song,context);
 }
 async getRecording(songId,context={}) {
  const value=id(songId);cancelled(context.signal);if(!value)return null;
  const {song:read,detail,lyric}=await readSongAndLyric(value,context);
  if(!read||read.id!==value)throw mismatch();
  const info=detail.track_info,song=bindReviewedSpotifySource(read,{albumID:info.album?.id,displayTitle:info.title,subtitle:info.subtitle},context);
  if(song!==read){boundLabels.set(song,boundLabels.get(read));if(albumRefs.has(read))albumRefs.set(song,albumRefs.get(read));}
  else {
   // A cached source hint is reused only after the same marker check.
   const state={};
   await admitLanguageMarkers(new Map([[value,song]]),context,context,state);
   await recoverArtistIdentities(new Map([[value,song]]),context,context,state);
  }
  if(!compatible(song,context))throw mismatch();
  languageEvidence.set(song,qqLanguageObservations(song.id,detail));
  bindSheetPermission(song,context);
  const lyrics=await fetchLyrics(song,context,lyric);
  if(!validReviewedClockSheet(song,context,lyrics?.timingSource,lyrics?.lines))throw mismatch();
  return {song,lyrics};
 }
 async searchLyrics(query,context={}){return discover(query,context);}
 async previewLyrics(songId,context={}) {
  const value=id(songId);cancelled(context.signal);if(!value)return null;
  const {song,lyric}=await readSongAndLyric(value,context);
  if(song?.id!==value)return null;
  try {
   const lyrics=await fetchLyrics(song,context,lyric,true);
   return lyrics?{song,lyrics}:null;
  }catch(error){
   if(error.code==='recording_mismatch')return null;
   throw error;
  }
 }
}
