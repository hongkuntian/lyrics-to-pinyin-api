import chinese from 'chinese-conv';
import {createRequire} from 'node:module';
import {cleanLyrics} from './lyric-quality.js';
import {neteaseDescriptiveTitleMatches} from './netease-title-evidence.js';
import {validTimingTimestamp,sourceDurationResolution} from './vocal-timing.js';
import {simplifyRecordingScript} from './recording-script.js';
import {recoveredArtistNames,reviewedSpotifyEvidence} from './artist-alias-recovery.js';
import {reviewedSpotifySource} from './spotify-reviewed-source.js';
import {lyricScriptFit} from './lyric-script.js';
import {alternateTitleSpelling} from './title-spelling.js';
import {parseRecordingTitle,stripTitleDescription,stripThemeDescriptionSuffix,sensitiveCredit,normalizeRecordingText,descriptionWorks,conflictingWorks,describedMedia,mediumKind} from './recording-title.js';
export {stripTitleDescription,stripDouyinDashDescription,stripThemeDescriptionSuffix,japaneseThemeSearchTitle,normalizeRecordingText,displayAddsOnlyEdition} from './recording-title.js';
const require=createRequire(import.meta.url);
const {artists:reviewedArtists}=require('../data/lyric-performers.json');
const escapePattern=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const artistNamePatterns=reviewedArtists.flatMap(artist=>artist.names).map(name=>new RegExp(
  `(?<![\\p{L}\\p{N}])${name.normalize('NFKC').trim().split(/\s+/u).map(escapePattern).join('\\s+')}(?![\\p{L}\\p{N}])`,'giu'));
const creditSeparator=/\s*(?:&|,|\/|、|\bfeat\.?\s+|\bft\.?\s+|\bfeaturing\s+|\bwith\s+)\s*/giu;
export const artistEntityNames = entities => (Array.isArray(entities)?entities:[]).slice(0,48)
  .filter(entity=>/^\d{1,20}$/.test(entity?.id??'') && typeof entity.name==='string' && entity.name.trim() && entity.name.length<=1024)
  .map(entity=>entity.name);
function splitCredits(value,entityNames=[]) {
  const text=value.normalize('NFKC');
  // Reviewed full artist names are single identities, even when their names
  // contain credit punctuation/words. This does not equate localized names.
  const patterns=[...artistNamePatterns,...entityNames.map(name=>new RegExp(
    `(?<![\\p{L}\\p{N}])${name.normalize('NFKC').trim().split(/\s+/u).map(escapePattern).join('\\s+')}(?![\\p{L}\\p{N}])`,'giu'))];
  const names=patterns.flatMap(pattern=>[...text.matchAll(pattern)].map(match=>[match.index,match.index+match[0].length]));
  const credits=[];let start=0;
  for(const match of text.matchAll(creditSeparator)) {
    if(names.some(([left,right])=>match.index>=left && match.index+match[0].length<=right)) continue;
    credits.push(text.slice(start,match.index));start=match.index+match[0].length;
  }
  credits.push(text.slice(start));return credits;
}
export class RecordingMismatchError extends Error {
  constructor(reason='recording_mismatch',matchDiagnostics) {
    super('No unambiguous matching recording found');this.code='recording_mismatch';this.reason=reason;
    if(matchDiagnostics)this.matchDiagnostics=matchDiagnostics;
  }
}
const unwrappedAlbum=value=>value.replace(/^Optional\("(.*)"\)$/, '$1');
export function normalizedAlbum(value) {
  return normalizeRecordingText(unwrappedAlbum(value).replace(/\s+-\s+(single|ep)$/i,''));
}
// A compilation's new-songs/year-range caption is presentation metadata, not
// permission to erase arbitrary edition labels. Use it only as weaker album
// ranking after every Spotify recording gate, retaining raw version evidence.
function spotifyCompilationAlbum(value) {
  const label=simplifyRecordingScript(unwrappedAlbum(value)).normalize('NFKC');
  const match=label.match(/^(.+?)\s*新歌\s*\+\s*((?:19|20)\d{2})\s*[~〜–—-]\s*((?:19|20)\d{2})\s*精选(?:辑)?\s*$/u);
  return match&&Number(match[2])<=Number(match[3])?normalizedAlbum(match[1]):null;
}
function spotifyAlbumScore(source,requested) {
  if(!source||!requested)return 0;
  const a=normalizedAlbum(source),b=normalizedAlbum(requested);
  if(a===b)return normalizeRecordingText(unwrappedAlbum(source))===normalizeRecordingText(unwrappedAlbum(requested))?3:2.5;
  const left=spotifyCompilationAlbum(source),right=spotifyCompilationAlbum(requested);
  // Two different printed ranges remain different editions. Only compare one
  // captioned label with the other's entire, unshortened base album.
  return left&&!right&&left===b||right&&!left&&right===a?2:0;
}
// Keep every contributor. Only explicit credit syntax is interchangeable; a solo
// recording, unnamed guest, remix or live suffix is never silently discarded.
export function recordingNames({title='',artist='',artist_entities=[]},knownEntities=[]) {
  const parsed=parseRecordingTitle(title);
  const entityNames=artistEntityNames([...artist_entities,...knownEntities]);
  const credits=[artist,...parsed.guests].flatMap(value=>splitCredits(value,entityNames))
    .map(normalizeRecordingText).filter(Boolean).sort();
  return {title:normalizeRecordingText(parsed.title),credits:[...new Set(credits)]};
}
export function sameRecordingNames(a,b) {
  return recordingNameFailure(a,b)===null;
}
function recordingNameFailure(first,second) {
  if(second.recordingProvider==='spotify')return spotifyNameFailure(first,second);
  if(first.recordingProvider==='spotify')return spotifyNameFailure(second,first);
  const entities=[...(first.artist_entities??[]),...(second.artist_entities??[])];
  const left=recordingNames(first,entities),right=recordingNames(second,entities);
  if(left.title!==right.title||worksConflict(first.title,second.title)||soundtrackMediumConflict(first,second))return 'title_conflict';
  return JSON.stringify(left.credits)===JSON.stringify(right.credits)?null:'contributor_conflict';
}
// Two titles whose soundtrack descriptions (bracket or dash) name works and
// share none are two songs, under every title policy.
const worksConflict=(a,b)=>conflictingWorks(parseRecordingTitle(a??'',{themeSuffix:true}),parseRecordingTitle(b??'',{themeSuffix:true}));
export function searchTitle(value) {
  return parseRecordingTitle(value).searchTitle;
}
// The same title once descriptions are set aside.
const sharedTitle=(left,right)=>normalizeRecordingText(left.title)===normalizeRecordingText(right.title);
// A same-reading spelling of the title (title-spelling.js) counts only on the
// played release at the played clock: QQ's whole seconds, or within 0.5 s.
const spelledOnRelease=(song,request,left,right)=>typeof song.album==='string'&&typeof request.album==='string'
  &&normalizedAlbum(song.album)!==''&&normalizedAlbum(song.album)===normalizedAlbum(request.album)
  &&Number.isFinite(song.duration)&&Number.isFinite(request.duration)
  &&(song.source==='qq'?song.duration===Math.floor(request.duration):Math.abs(song.duration-request.duration)<=.5)
  &&alternateTitleSpelling(left.title,right.title);
export function sameSpotifyTitle(songTitle,requestTitle) {
  const left=parseRecordingTitle(songTitle,{themeSuffix:true}),right=parseRecordingTitle(requestTitle,{themeSuffix:true});
  return sharedTitle(left,right)&&!conflictingWorks(left,right);
}
// A QQ row's bare trailing language marker, `红日 (粤语)` or `红日 (粤语)
// (《他来自天堂》电视剧主题曲)`: the first bracket after the base title holds
// exactly one marker and nothing else, and only brackets follow it. Returns
// the title with that bracket removed, or null. `版` forms, compound markers
// (国粤语) and any other wording are not markers.
const languageMarkers=Object.freeze({'粤语':'yue','粵語':'yue','国语':'cmn','國語':'cmn'});
const markerPairs={'(':')','[':']','【':'】'};
export function bareLanguageMarker(title) {
  if(typeof title!=='string')return null;
  const text=title.normalize('NFKC').trim(),first=text.search(/[([【]/u);
  if(first<=0)return null;
  const base=text.slice(0,first).trim();
  if(!base||/[)\]】]/u.test(base))return null;
  const groups=[];let at=first;
  while(at<text.length) {
    while(at<text.length&&/\s/u.test(text[at]))at++;
    if(at>=text.length)break;
    const close=markerPairs[text[at]];if(!close)return null;
    const end=text.indexOf(close,at+1);if(end<0)return null;
    const inner=text.slice(at+1,end);if(/[([【)\]】]/u.test(inner))return null;
    groups.push(inner.trim());at=end+1;
  }
  if(!groups.length||!Object.hasOwn(languageMarkers,groups[0])||groups.slice(1).some(group=>Object.hasOwn(languageMarkers,group)))return null;
  return {marker:groups[0],language:languageMarkers[groups[0]],title:[base,...groups.slice(1).map(group=>`(${group})`)].join(' ')};
}
// Any language wording in a request title, marked or bracketed, `(國)`,
// `- 國語版`, `(粤语版)`. Such a request keeps today's matching.
const requestLanguageWording=/粤语|粵語|国语|國語|广东话|廣東話|普通话|普通話|(?:^|[\s(（[【「\-–—])(?:粤|粵|国|國)\s*版?\s*(?:$|[)）\]】」])/u;
export const hasRequestLanguageMarker=title=>typeof title!=='string'||requestLanguageWording.test(title.normalize('NFKC'));
// The leading title text before any bracket or dash subtitle, for comparing
// the other tracks of one album.
export const titleStem=value=>typeof value==='string'?normalizeRecordingText(value.normalize('NFKC').split(/[([【]|\s[-–—]\s/u)[0]):'';
// The stems an album track's title can claim: its title stem, and that stem
// without a trailing Mandarin or Cantonese suffix in any spelling the stem
// keeps (`红日-国语版`, `红日：国语版`, `紅日 國語`, `红日粤语`): the
// normalized stem has lost its punctuation, spaces and traditional forms.
// A competing rendition under any such spelling shares the title stem.
const dialectStemSuffix=/(?:国语|國語|粤语|粵語|广东话|廣東話|普通话|普通話)版?$/u;
export function albumTrackStems(value) {
  const stem=titleStem(value);if(!stem)return [];
  const bare=stem.replace(dialectStemSuffix,'');
  return [...new Set([stem,...(bare?[bare]:[])])];
}
// The preconditions of QQ language-marker admission that the request and row
// alone decide (no album track list): an App Remote Spotify request whose
// title has no language wording, and a QQ row on exactly the request's album
// whose title is the request's title plus one bare trailing marker.
export function languageMarkerCandidate(song,request) {
  if(song?.source!=='qq'||request?.recordingProvider!=='spotify'||request.creditedArtistsComplete!==false
    ||typeof request.title!=='string'||hasRequestLanguageMarker(request.title)
    ||typeof song.album!=='string'||typeof request.album!=='string')return null;
  const album=normalizedAlbum(song.album);
  if(!album||album!==normalizedAlbum(request.album))return null;
  const parsed=bareLanguageMarker(song.title);
  if(!parsed||!sameSpotifyTitle(parsed.title,request.title))return null;
  return parsed;
}
// The marker-free title of a QQ row admitted with album evidence (qq.js reads
// the album's track list and finds no other track with the same title stem).
// Every request-bound precondition is checked again here, so the evidence
// survives copies and serialized candidates but admits nothing else.
export function qqLanguageMarkerTitle(song,request) {
  const evidence=song?.qqLanguageMarkerEvidence;
  if(evidence===undefined||!evidence||typeof evidence!=='object'||Array.isArray(evidence)||Object.keys(evidence).length!==3
    ||evidence.version!==1||evidence.sourceID!==String(song.id)||!/^[1-9]\d{0,19}$/.test(evidence.sourceID))return null;
  const parsed=languageMarkerCandidate(song,request);
  return parsed&&parsed.marker===evidence.marker?parsed.title:null;
}
function isLive(value) {
  return /\blive\b|演唱会|现场/i.test(chinese.sify(value));
}
// One trailing release-level live marker: `Album (Live)`, `Album - Live`, or
// the marker closing a bracketed Han caption, as in `Show (第12期Live)` or
// `Show (第十期 live)`. The caption marker needs the caption's own opening
// bracket.
const captionLiveMarker=[['\\(','\\)'],['\\[','\\]'],['（','）'],['【','】']]
  .map(([open,close])=>`(?<=${open}[^${open}${close}]*\\p{Script=Han}\\s*)(?:live|现场|現場)\\s*版?(?=\\s*${close}\\s*$)`).join('|');
const releaseLiveMarker=new RegExp(`(?:\\s*[-–—]\\s*(?:live|现场|現場)\\s*版?|\\s*(?:\\(\\s*(?:live|现场|現場)\\s*版?\\s*\\)|\\[\\s*(?:live|现场|現場)\\s*版?\\s*\\]|（\\s*(?:live|现场|現場)\\s*版?\\s*）|【\\s*(?:live|现场|現場)\\s*版?\\s*】))\\s*$|${captionLiveMarker}`,'iu');
// One release name printed two ways: the same normalized album, or one that
// differs only by how an episode is numbered (`第十期`, `第10期`) or where a
// soundtrack names its medium (`电视剧《甲》原声带`, `甲 电视剧原声带`). With
// `live`, when both titles already identify a live version, catalogs can
// also disagree about repeating the live marker on the release.
export function sameReleaseName(left,right,{live=false}={}) {
  if(typeof left!=='string'||typeof right!=='string')return false;
  const a=normalizedAlbum(left),b=normalizedAlbum(right);
  if(!a||!b)return false;
  if(a===b||arabicEpisodes(a)===arabicEpisodes(b)||reorderedSoundtrackAlbum(left,right))return true;
  if(!live)return false;
  const strip=value=>arabicEpisodes(normalizedAlbum(unwrappedAlbum(value).normalize('NFKC').replace(releaseLiveMarker,'')));
  const l=strip(left),r=strip(right);
  return !!l&&l===r;
}
// A provider row's release against the request's (sameReleaseName).
export const sameReleaseLabel=(song,request)=>sameReleaseName(song?.album,request?.album,
  {live:isLive(song?.title??'')&&isLive(request?.title??'')});
// ID-anchored QQ admission requires the same album (sameReleaseLabel), or
// one of the two soundtrack layouts below.
export function sameIdentityAlbum(song,request) {
  if(typeof song?.album!=='string'||typeof request?.album!=='string')return false;
  if(sameReleaseLabel(song,request))return true;
  const a=normalizedAlbum(song.album),b=normalizedAlbum(request.album);
  return !!a&&!!b&&(soundtrackAlbumOfSingle(a,b,request.title)||sameSoundtrackRelease(a,b,request.title));
}
// An episode number written in Han numerals or digits, `第十期` and `第10期`,
// is one episode. Only a complete `第…期` (集, 季, 场, 回, 话) marker in the
// normalized album is rewritten; every other character must still match.
const hanDigit={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
// Digits are read one by one only with a written zero (`一〇`); `三四`
// can mean two episodes, and a zero cannot lead a unit (`零十`).
function hanNumber(text) {
  if(/^\d{1,4}$/u.test(text))return Number(text);
  if(!/[十百]/u.test(text)) {
    if(text.length===1)return hanDigit[text];
    return /[零〇]/u.test(text)&&text.length<=3&&!/^[零〇]/u.test(text)?Number([...text].map(c=>hanDigit[c]).join('')):null;
  }
  let total=0,current=null;
  for(const c of text) {
    if(c in hanDigit){if(current!==null&&current!==0)return null;current=hanDigit[c];continue;}
    const unit=c==='十'?10:100;
    if(current===0||unit===10&&total%100>=10||unit===100&&total>=100)return null;
    total+=(current??1)*unit;current=null;
  }
  return total+(current??0);
}
const episodeMarker=/第(\d{1,4}|[零〇一二两三四五六七八九十百]{1,6})(期|集|季|场|回|话)/gu;
const arabicEpisodes=value=>value.replace(episodeMarker,(marker,number,unit)=>{
  const n=hanNumber(number);return Number.isInteger(n)?`第${n}${unit}`:marker;
});
// A soundtrack album can name its medium before the quoted work,
// `电视剧《甲》原声带`, or after it, `甲 电视剧原声带`. That is one release
// when the other album is exactly the work followed by the same label, and
// the label is a soundtrack label. Another work, medium or label stays
// another release.
const prefixedSoundtrack=/^(电影|动画电影|网络电影|电视电影|电视剧|电视连续剧|连续剧|网剧|网络剧|剧集|影集|影视剧|影视|动画)\s*《([^《》]+)》\s*([^《》]*)$/u;
function reorderedSoundtrackAlbum(left,right) {
  for(const [quoted,plain] of [[left,right],[right,left]]) {
    const match=simplifyRecordingScript(unwrappedAlbum(quoted).normalize('NFKC')).trim().match(prefixedSoundtrack);
    if(!match)continue;
    const work=normalizeRecordingText(match[2]),label=normalizeRecordingText(match[1]+match[3]);
    if(work&&(mediumSoundtrackLabel.test(label)||soundtrackAlbumLabel.test(label))&&normalizedAlbum(plain)===work+label)return true;
  }
  return false;
}
// Spotify often carries a theme song as a single named after the track, while
// native catalogs file it on the work's soundtrack album. The single must be
// self-titled and its title must name exactly one work, `全世界的雨
// (《八仙！》电影主题曲)`; the source album must be that work's name followed
// only by a soundtrack label, `八仙！ 电影原声专辑`.
const soundtrackAlbumLabel=/^(?:电影|电视剧|影视剧|影视|剧集|网剧|动画|动画电影)?原声(?:音乐|大碟|专辑|带|集)*$|^ost$|^(?:original)?(?:motionpicture|television|series)?soundtrack$/u;
// A film and a series are different releases (`mediumKind`).
// A title that describes its work in one medium is not on that work's
// soundtrack album in the other medium: `Synthetic (《甲》电影故事曲)` and a
// `Synthetic` filed on `甲 电视剧原声带` are two songs, under every policy.
// The album is the work's name followed only by a soundtrack label that names
// a medium; this refusal reads more label wording than the equivalence above
// admits (`甲 电视连续剧原声带`, `甲 Original Drama Soundtrack`), and another
// work's album (`甲乙 电视剧原声带`) is not that work's. A theatrical edition
// (`甲 剧场版原声带`) and a television film (`电视电影`, `TV Movie`,
// `Made-for-TV Movie`) are films, and a Latin `TV` label is television
// (`Alpha Original TV Soundtrack`), as in a description.
const mediumSoundtrackLabel=/^(?:原创)?(?:电影|动画电影|网络电影|电视电影|剧场版|电视剧|电视连续剧|连续剧|网剧|网络剧|剧集|影集)(?:原创)?(?:原声(?:音乐|大碟|专辑|带|集|碟)*|ost)$|^(?:the)?(?:original)?(?:motionpicture|movie|film|television|tv|tvseries|tvdrama|(?:madefor)?(?:tv|television)(?:movie|film)|series|drama|webseries)(?:original)?(?:soundtrack(?:album)?|score|ost)$/u;
const labelMedium=label=>mediumKind(label.replace(/^((?:the)?(?:original)?)tv(?=(?:original)?(?:soundtrack|score|ost))/u,'$1television'));
function releasedInOtherMedium(title,album) {
  if(typeof title!=='string'||typeof album!=='string')return false;
  const released=normalizedAlbum(album);if(!released)return false;
  for(const [work,kinds] of describedMedia(parseRecordingTitle(title,{themeSuffix:true})).works) {
    if(!kinds.size||!released.startsWith(work))continue;
    const label=released.slice(work.length),kind=labelMedium(label);
    if(mediumSoundtrackLabel.test(label)&&kind&&!kinds.has(kind))return true;
  }
  return false;
}
const withoutMediumRefusal=Symbol('withoutMediumRefusal');
const soundtrackMediumConflict=(a,b)=>!a?.[withoutMediumRefusal]&&!b?.[withoutMediumRefusal]
  &&(releasedInOtherMedium(a?.title,b?.album)||releasedInOtherMedium(b?.title,a?.album));
// One named film or series can have a generic 影视 soundtrack label on
// Spotify and a medium-specific one on QQ. Require the title to supply that
// medium independently and both albums to contain only the work and label.
function sameSoundtrackRelease(sourceAlbum,requestAlbum,title,{localized=false}={}) {
  if(typeof title!=='string'||!requestAlbum.includes('原声'))return false;
  const media=describedMedia(parseRecordingTitle(title,{themeSuffix:true}));
  if(media.works.size!==1||media.both.size||media.workless.size)return false;
  const [[work,kinds]]=media.works;
  if(kinds.size!==1||!requestAlbum.startsWith(work)||!sourceAlbum.startsWith(work))return false;
  const label=sourceAlbum.slice(work.length),caption=requestAlbum.slice(work.length);
  if(!/^(?:电影|电视剧)原声(?:音乐|大碟|专辑|带|集)?$/u.test(label)||!kinds.has(mediumKind(label)))return false;
  if(localized&&sourceAlbum===requestAlbum)return true;
  return (localized||caption.startsWith('影视'))&&/^(?:影视)?原声(?:音乐|大碟|专辑|带|集)?$/u.test(caption);
}
export function qqThemeCredit(parsed) {
  if(!parsed||parsed.descriptions.length!==1)return null;
  const works=descriptionWorks(parsed);
  if(works.size!==1)return null;
  const [work]=works,description=normalizeRecordingText(parsed.descriptions[0]);
  const role=description.match(/(?:插曲|(?:片[头尾])?主题曲|片[头尾]曲)$/u)?.[0];
  if(!role)return null;
  const kind=['电视剧','剧集','电影'].find(m=>description===m+work+role||description===work+m+role);
  if(!kind)return null;
  const medium=kind==='剧集'?'电视剧':kind;
  return {work,medium,role};
}
export function matchesQQThemeSubtitle(subtitle,{work,medium,role}) {
  if(typeof subtitle!=='string'||subtitle.length>512)return false;
  const label=simplifyRecordingScript(subtitle.normalize('NFKC')).trim();
  const match=label.match(/^《([^《》]+)》\s*(电视剧|电影)(插曲|(?:片[头尾])?主题曲|片[头尾]曲)$/u);
  return !!match&&normalizeRecordingText(match[1])===work&&match[2]===medium&&match[3]===role;
}
// QQ can move the entire theme credit to its subtitle. Only for a solo
// artist resolved by ID or by the same recording in two catalog languages.
// Require the same work, medium and role. Compare the two release layouts
// without stripping arbitrary labels.
export function qqThemeRelease(song,request,{pendingSubtitle=false}={}) {
  if(song.source!=='qq'||request.recordingProvider!=='spotify'||request.creditedArtistIDs?.length!==1
    ||request.creditedArtistNames?.length!==1||song.creditedArtistNames?.length!==1
    ||!Number.isInteger(song.duration)||song.duration!==Math.floor(request.duration)
    ||typeof song.album!=='string'||typeof request.album!=='string')return false;
  const parsed=bareSoundtrackTitle(song,request);
  const credit=qqThemeCredit(parsed);
  if(!credit)return false;
  const {work,medium}=credit;
  const album=normalizedAlbum(request.album),source=normalizedAlbum(song.album);
  const single=album===normalizeRecordingText(request.title)&&source===normalizeRecordingText(song.title);
  // The medium can precede the work on the streaming release.
  const prefix=medium+work,caption=album.slice(prefix.length);
  const soundtrack=album.startsWith(prefix)&&/^(?:影视)?原声(?:音乐|大碟|专辑|带|集)?$/u.test(caption)
    &&source===work+medium+caption;
  if(!single&&!soundtrack)return false;
  if(pendingSubtitle&&song.subtitle===undefined)return true;
  return matchesQQThemeSubtitle(song.subtitle,credit);
}
// Spotify can release a theme song as a self-titled single whose title
// describes it, `同我 (《尚公主》影视剧言尚人物主题曲)`, while QQ files it on that
// work's soundtrack album, `尚公主 影视原声带`, and moves the whole
// description to its subtitle. Require the one work's soundtrack album
// (soundtrackAlbumOfSingle), the same base title and a QQ subtitle that
// repeats the description exactly. A pending subtitle only permits the
// detail read that supplies it.
export function qqSoundtrackOfSingle(song,request,{pendingSubtitle=false}={}) {
  if(song?.source!=='qq'||request?.recordingProvider!=='spotify'||typeof song.album!=='string'||typeof request.album!=='string')return false;
  const parsed=bareSoundtrackTitle(song,request);
  if(!parsed||parsed.descriptions.length!==1
    ||!soundtrackAlbumOfSingle(normalizedAlbum(song.album),normalizedAlbum(request.album),request.title))return false;
  if(pendingSubtitle&&song.subtitle===undefined)return true;
  const description=normalizeRecordingText(parsed.descriptions[0]);
  return typeof song.subtitle==='string'&&song.subtitle.length<=512&&!!description
    &&normalizeRecordingText(song.subtitle)===description;
}
// A plain provider title can omit a single soundtrack description. Require
// the named work on the actual release, even when both album strings match.
function bareSoundtrackTitle(song,request) {
  const p=parseRecordingTitle(request.title,{themeSuffix:true});
  if(p.malformedAnnotations||p.rules.length!==1||!['theme_description_suffix','soundtrack_description'].includes(p.rules[0])
    ||!normalizeRecordingText(p.title)||normalizeRecordingText(p.title)!==normalizeRecordingText(song.title)
    ||soundtrackMediumConflict(song,request))return null;
  return p;
}
export function bareSoundtrackMatch(song,request,{localized=false}={}) {
  const p=bareSoundtrackTitle(song,request);
  if(!p)return false;
  // The localized QQ match has no independent singer votes. Even identical
  // albums must name the medium in the Spotify title.
  if(localized)return sameSoundtrackRelease(normalizedAlbum(song.album),normalizedAlbum(request.album),request.title,{localized});
  if(!sameIdentityAlbum(song,request))return false;
  const works=descriptionWorks(p),album=normalizedAlbum(song.album);
  if(works.size!==1)return false;
  const [work]=works;
  return album.startsWith(work)&&soundtrackAlbumLabel.test(album.slice(work.length));
}
function soundtrackAlbumOfSingle(sourceAlbum,requestAlbum,requestTitle) {
  if(typeof requestTitle!=='string'||requestAlbum!==normalizeRecordingText(requestTitle))return false;
  const parsed=parseRecordingTitle(requestTitle,{themeSuffix:true}),works=descriptionWorks(parsed);
  if(works.size!==1)return false;
  const [work]=works;
  if(!sourceAlbum.startsWith(work)||!soundtrackAlbumLabel.test(sourceAlbum.slice(work.length)))return false;
  // The work's own medium (`describedMedia`), not another description's. A
  // work described in two media, in two parts (`《甲》电视剧主题曲 - 电影版`)
  // or in one (`《甲》电影及电视剧主题曲`), names no one medium, so its single
  // is the soundtrack of neither.
  const media=describedMedia(parsed),described=media.both.has(work)?new Set(['film','series']):media.works.get(work);
  const released=mediumKind(sourceAlbum.slice(work.length));
  return !described?.size||!released||described.size===1&&described.has(released);
}
function version(value='') {
  const text=chinese.sify(value);
  return [isLive(text), /\bdemo\b|概念版|小样/i.test(text), /\b(remix|instrumental|karaoke)\b|伴奏/i.test(text)];
}
// Soft name equivalence is request-bound evidence, never unrestricted fuzzy search.
// All rules require the same album and near-identical duration plus a catalog ID.
const soloArtist = value => typeof value==='string' && value.trim() && !/[&,/、]/u.test(value) && !sensitiveCredit.test(value);
function reversedSoloName(a,b) {
  const latin='[\\p{Script=Latin}\\p{M}]+';
  const ordered=new RegExp(`^(${latin})\\s+(${latin})$`,'u');
  const reversed=new RegExp(`^(${latin})\\s*,\\s*(${latin})$`,'u');
  for(const [left,right] of [[a,b],[b,a]]) {
    const normal=left.normalize('NFKC').trim().match(ordered),inverted=right.normalize('NFKC').trim().match(reversed);
    if(normal && inverted && normalizeRecordingText(normal[1])===normalizeRecordingText(inverted[2]) && normalizeRecordingText(normal[2])===normalizeRecordingText(inverted[1])) return true;
  }
  return false;
}
function compoundStageName(a,b) {
  for(const [compound,plain] of [[a,b],[b,a]]) {
    if(!soloArtist(compound) || !soloArtist(plain)) continue;
    const parts=compound.normalize('NFKC').match(/^([\p{Script=Han}]{2,8})\s*\(([\p{Script=Han}]{2,12})\)$/u);
    if(parts && normalizeRecordingText(parts[2])===normalizeRecordingText(plain)) return true;
  }
  return false;
}
export function artistPrefixTitle(title,artists) {
  const parts=title.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
  if(!parts || !artists.some(artist=>soloArtist(artist) && normalizeRecordingText(parts[1])===normalizeRecordingText(artist))) return title;
  return parts[2];
}
function oneLongLatinEdit(a,b) {
  const left=normalizeRecordingText(a),right=normalizeRecordingText(b);
  if(!/^[\p{Script=Latin}\p{M}0-9]+$/u.test(left) || !/^[\p{Script=Latin}\p{M}0-9]+$/u.test(right)
    || (left.match(/[a-z]/g) || []).length<20 || (right.match(/[a-z]/g) || []).length<20
    || Math.abs(left.length-right.length)>1 || JSON.stringify(left.match(/\d+/g))!==JSON.stringify(right.match(/\d+/g))) return false;
  let i=0,j=0,edits=0;
  while(i<left.length && j<right.length) {
    if(left[i]===right[j]) {i++;j++;continue;}
    if(++edits>1) return false;
    // Unchanged accents are allowed; only an ASCII letter may be corrected.
    if(left.length>=right.length) {if(!/[a-z]/.test(left[i])) return false;i++;}
    if(right.length>=left.length) {if(!/[a-z]/.test(right[j])) return false;j++;}
  }
  const tail=left.slice(i)+right.slice(j);
  return edits+tail.length===1 && (!tail || /^[a-z]$/.test(tail));
}
export function metadataEquivalence(song,request) {
  if(sameRecordingNames(song,request)||worksConflict(song.title,request.title)||soundtrackMediumConflict(song,request)) return null;
  if(!/^\d{1,20}$/.test(request.catalog_id || '') || !song.album || !request.album
    || !normalizedAlbum(song.album) || normalizedAlbum(song.album)!==normalizedAlbum(request.album)
    || !Number.isFinite(song.duration) || !Number.isFinite(request.duration) || Math.abs(song.duration-request.duration)>0.5) return null;
  if([song.artist,request.artist,song.title,request.title].some(value=>typeof value!=='string' || sensitiveCredit.test(value))) return null;
  const rules=[],left=recordingNames(song),right=recordingNames(request);
  if(JSON.stringify(left.credits)!==JSON.stringify(right.credits)) {
    if(reversedSoloName(song.artist,request.artist)) rules.push('reversed_solo_artist');
    else if(compoundStageName(song.artist,request.artist)) rules.push('compound_stage_name');
    else return null;
  }
  if(left.title!==right.title) {
    const artists=[song.artist,request.artist];
    const a=artistPrefixTitle(stripTitleDescription(song.title),artists),b=artistPrefixTitle(stripTitleDescription(request.title),artists);
    if(normalizeRecordingText(a)===normalizeRecordingText(b)) rules.push('artist_prefixed_title');
    else if(oneLongLatinEdit(a,b)) {
      if(a!==stripTitleDescription(song.title) || b!==stripTitleDescription(request.title)) rules.push('artist_prefixed_title');
      rules.push('long_title_typo');
    } else if(normalizeRecordingText(stripTitleDescription(stripThemeDescriptionSuffix(song.title)))===normalizeRecordingText(stripTitleDescription(stripThemeDescriptionSuffix(request.title)))) rules.push('theme_description_suffix');
    else return null;
  }
  return rules.length ? {rules}:null;
}
function equivalentLyrics(a,b) {
  if (!Number.isFinite(a.duration) || !Number.isFinite(b.duration) || Math.abs(a.duration-b.duration)>0.5) return false;
  if (JSON.stringify(version(a.album))!==JSON.stringify(version(b.album))) return false;
  const instrumental=song=> {
    const data=cleanLyrics(song.lyricsData,{duration:song.duration});
    return data?.instrumental===true && data.lines.length===0;
  };
  // Instrumental copies have no text fingerprint. Require the full matching
  // album and names in addition to both sources' explicit instrumental flag.
  // An empty response, another album, or actual vocal text cannot form a tie.
  if(instrumental(a) || instrumental(b)) return instrumental(a) && instrumental(b)
    && !!a.album && !!b.album && !!normalizedAlbum(a.album)
    && normalizedAlbum(a.album)===normalizedAlbum(b.album) && sameRecordingNames(a,b);
  const canonical=song=> {
    const data=song.lyricsData;
    const bounds={duration:song.duration,durationResolution:sourceDurationResolution(data,song.id)};
    if(data?.lines?.some(line=>line.timestamp!=null && !validTimingTimestamp(line.timestamp,bounds))) return null;
    const lines=cleanLyrics(data,{duration:song.duration})?.lines;
    if (!lines?.length) return null;
    return JSON.stringify(lines.map(line=>[line.timestamp ?? null,normalizeRecordingText(line.text)]));
  };
  const left=canonical(a);
  return left!==null && left===canonical(b);
}
export function recordingScore(song, request) {
  return evaluateRecordingMatch(song,request).score;
}
// The score without the soundtrack-album medium refusal, which `72b57db` did
// not have: NetEase's choice of its second query keeps `72b57db`'s decision,
// while admission still refuses.
export function routingRecordingScore(song, request) {
  return evaluateRecordingMatch(song,{...request,[withoutMediumRefusal]:true}).score;
}
const rejectedMatch=reason=>({score:-1,reason,rules:[]});
// The Spotify gates that read no names or titles: versions, ISRC, explicit
// flag and duration. Returns the refusal reason, or null.
export function spotifyGateFailure(song,request) {
  if(!sameRecordingVersions(song,request))return 'version_conflict';
  if(song.isrc&&request.isrc&&song.isrc!==request.isrc)return 'isrc_conflict';
  if(typeof song.explicit==='boolean'&&typeof request.explicit==='boolean'&&song.explicit!==request.explicit)return 'explicit_conflict';
  if(!Number.isFinite(song.duration)||song.duration<=0||!Number.isFinite(request.duration)
    ||Math.abs(song.duration-request.duration)>3&&!reviewedSpotifySource(song,request))return 'duration_conflict';
  return null;
}
function evaluateRecordingMatch(song,request) {
  if(request.recordingProvider==='spotify') {
    const gate=spotifyGateFailure(song,request);
    if(gate)return rejectedMatch(gate);
    const failure=spotifyNameFailure(song,request);
    if(failure)return rejectedMatch(failure);
    const albumScore=spotifyAlbumScore(song.album,request.album);
    return {score:3-Math.abs(request.duration-song.duration)/10+albumScore,reason:null,
      rules:albumScore===2?['compilation_album_caption']:[]};
  }
  if(typeof song.explicit==='boolean'&&typeof request.explicit==='boolean'&&song.explicit!==request.explicit)return rejectedMatch('explicit_conflict');
  const failure=recordingNameFailure(song,request),strict=failure===null;
  const equivalence=strict?null:metadataEquivalence(song,request);
  if(!strict&&!equivalence)return rejectedMatch(failure);
  if(request.album&&song.album&&JSON.stringify(version(`${request.title} ${request.album}`))!==JSON.stringify(version(`${song.title} ${song.album}`)))return rejectedMatch('version_conflict');
  let score = strict ? 1:0.75;
  if (request.duration != null && song.duration != null) {
    const difference = Math.abs(request.duration-song.duration);
    if(difference>3)return rejectedMatch('duration_conflict');
    score += 2 - difference/10;
  }
  if (request.album && song.album && normalizedAlbum(request.album)===normalizedAlbum(song.album)) {
    // A release suffix is useful fallback evidence, but must not erase the
    // distinction when an exact album match also exists (e.g. Mojito).
    score += normalizeRecordingText(unwrappedAlbum(request.album))===normalizeRecordingText(unwrappedAlbum(song.album)) ? 3:2.5;
  }
  return {score,reason:null,rules:equivalence?.rules??[]};
}
function matchExplanation(song,request,match) {
  const policy=request.recordingProvider==='spotify'?'spotify':'legacy';
  const rules=[...new Set([song.title,request.title].flatMap(title=>typeof title==='string'?parseRecordingTitle(title,{themeSuffix:policy==='spotify'}).rules:[]).concat(match.rules))];
  return {version:1,policy,accepted:match.score>=0,score:match.score,reason:match.reason??(match.score>=0?null:'metadata_conflict'),rules};
}
export function explainRecordingMatch(song,request) {
  return matchExplanation(song,request,evaluateRecordingMatch(song,request));
}
function mismatchError(reason,evaluated,request,relevant=evaluated) {
  const candidates=relevant.slice(0,8).map(({song,match})=>{
    const sourceID=String(song.id??'');
    return {sourceID:/^[A-Za-z0-9_-]{1,80}$/.test(sourceID)?sourceID:null,...matchExplanation(song,request,match)};
  });
  return new RecordingMismatchError(reason,{version:1,totalCandidates:evaluated.length,candidates});
}
export function usableLineTiming(lines,duration) {
  return lines?.length>=2&&lines.every(({timestamp:t},i)=>Number.isFinite(t)&&t>=0&&t<=duration
    &&(!i||t>=lines[i-1].timestamp))&&lines.at(-1).timestamp>lines[0].timestamp;
}
const lyricText=song=>normalizeRecordingText((song.lyricsData?.lines??[]).map(line=>line.text??'').join(''));
// When metadata ties exactly, a words-only duplicate is not a competing
// timeline. Leave every timed copy for the usual ambiguity check.
function withoutPlainDuplicates(tied,request) {
  const first=tied[0];
  if(tied.length<2||!first.album||!Number.isFinite(request.duration))return tied;
  const text=lyricText(first);
  if(!text||!tied.every(song=>song.album&&normalizedAlbum(song.album)===normalizedAlbum(first.album)
    &&song.duration===first.duration&&lyricText(song)===text))return tied;
  const timed=tied.filter(song=>song.lyricsData.lines.some(line=>line.timestamp!=null));
  return timed.length&&timed.every(song=>usableLineTiming(song.lyricsData.lines,Math.min(song.duration,request.duration)))?timed:tied;
}
export function findRecording(songs, request, {preferTimedDuplicate=false}={}) {
  if (!songs.length) return null;
  const evaluated=songs.map(song=>({song,match:evaluateRecordingMatch(song,request)}));
  const ranked=evaluated.map(({song,match})=>({song,score:match.score,
    recovery:request.recordingProvider==='spotify'&&song.artistAliasEvidence?1:0}))
    .filter(x=>x.score>=0).sort((a,b)=>a.recovery-b.recovery||b.score-a.score);
  if (!ranked.length) {
    if(request.recordingProvider==='spotify')throw mismatchError(spotifyMismatchReason(evaluated),evaluated,request);
    const bareTitle=title=>normalizeRecordingText(stripTitleDescription(title).replace(/\(\s*(?:live|remastered?|重制版|重製版)\s*\)/giu,''));
    const versionConflict=songs.some(song=>bareTitle(song.title)===bareTitle(request.title)
      && normalizeRecordingText(song.title)!==normalizeRecordingText(request.title)
      && JSON.stringify(recordingNames(song).credits)===JSON.stringify(recordingNames(request).credits));
    throw mismatchError(versionConflict?'version_conflict':'recording_mismatch',evaluated,request);
  }
  // An explicit provider alias remains stronger than a recovered name order.
  let tied=ranked.filter(item=>item.recovery===ranked[0].recovery&&Math.abs(item.score-ranked[0].score)<1e-9).map(item=>item.song);
  if(preferTimedDuplicate)tied=withoutPlainDuplicates(tied,request);
  if(tied.some(song=>song.id!==tied[0].id&&!equivalentLyrics(tied[0],song)))throw mismatchError('duplicate_candidates',evaluated,request,evaluated.filter(({song})=>tied.includes(song)));
  return tied.sort((a,b)=>String(a.id).localeCompare(String(b.id),'en',{numeric:true}))[0];
}

// Prefer usable timing only after establishing the recording. A release suffix
// alone must not strand plain lyrics when a near-identical timed copy exists.
export function findLyricsRecording(songs, request) {
  const compatible=songs.filter(song=>recordingScore(song,request)>=0);
  const scriptFit=song=>lyricScriptFit({target:request,song,lyrics:song.lyricsData});
  if(compatible.some(song=>scriptFit(song)===1)&&compatible.some(song=>scriptFit(song)===-1))songs=compatible.filter(song=>scriptFit(song)!==-1);
  const best=findRecording(songs,request,{preferTimedDuplicate:true});
  return preferTimedLyrics(best,songs,request);
}

export function preferTimedLyrics(best,songs,request) {
  if(!best||usableLineTiming(best.lyricsData?.lines,Math.min(best.duration,request.duration)))return best;
  if(!Number.isFinite(request.duration) || !Number.isFinite(best.duration) || !best.album) return best;
  const original=lyricText(best);
  if(!original) return best;
  const candidates=songs.filter(song=> {
    if(recordingScore(song,request)<0 || !song.album || normalizedAlbum(song.album)!==normalizedAlbum(best.album)
       || !Number.isFinite(song.duration))return false;
    // Inside Spotify's ordinary gate, prefer timing over a closer metadata
    // duration only for the requested release and an exact transcription.
    if(Math.abs(song.duration-best.duration)>0.5&&(request.recordingProvider!=='spotify'
      ||normalizedAlbum(request.album??'')!==normalizedAlbum(best.album)
      ||Math.abs(song.duration-request.duration)>3||lyricText(song)!==original))return false;
    const lines=song.lyricsData?.lines?.filter(line=>line.text?.trim()) || [];
    if(!usableLineTiming(lines,Math.min(song.duration,request.duration)))return false;
    const candidate=lyricText(song);
    if(candidate===original) return true;
    // Permit only tiny insertions (e.g. a transcribed ad-lib), never changed or
    // reordered words or a missing verse. Work is linear in lyric length.
    const left=Array.from(original),right=Array.from(candidate);
    const [short,long]=left.length<right.length ? [left,right]:[right,left];
    if(long.length-short.length>Math.min(8,Math.floor(short.length*0.02))) return false;
    let index=0;
    for(const character of long) if(character===short[index]) index++;
    return index===short.length;
  });
  try { return findRecording(candidates,request) || best; }
  catch(error) { if(error.code==='recording_mismatch') return best; throw error; }
}


// Opt-in adapter for Spotify: complete catalog names are indivisible credits.
// The search-only joined string is never used as the request credit identity.
// Returns up to `limit` distinct readings; a result of `limit` readings may be
// incomplete.
export function creditSegmentations(value,knownNames,{limit=2}={}) {
  if(typeof value!=='string'||!value.trim())return [];
  const text=value.normalize('NFKC').trim(),known=new Set(knownNames.map(normalizeRecordingText));
  const separators=[...text.matchAll(creditSeparator)].map(m=>({left:m.index,right:m.index+m[0].length}));
  const memo=new Map();
  const visit=start=>{
    if(memo.has(start))return memo.get(start);
    const found=[];
    for(const cut of [...separators.filter(s=>s.left>=start),{left:text.length,right:text.length}]) {
      const token=normalizeRecordingText(text.slice(start,cut.left));
      if(!token||!known.has(token))continue;
      const tails=cut.right===text.length?[[]]:visit(cut.right);
      for(const tail of tails) {
        const result=[token,...tail];
        if(!found.some(old=>JSON.stringify(old)===JSON.stringify(result)))found.push(result);
        if(found.length>=limit)break;
      }
      if(found.length>=limit)break;
    }
    memo.set(start,found);return found;
  };
  return visit(0);
}
const structuredNames=song=>Array.isArray(song.creditedArtistNames)&&song.creditedArtistNames.length>0
  &&song.creditedArtistNames.every(n=>typeof n==='string'&&n.trim())?song.creditedArtistNames:null;
export function sameSpotifyRecordingNames(song,request) {
  return spotifyNameFailure(song,request)===null;
}
function spotifyNameFailure(song,request) {
  const requested=structuredNames(request);if(!requested||typeof song.title!=='string'||typeof request.title!=='string')return 'contributor_conflict';
  // An explicitly supplied invalid source array cannot fall back to flat text.
  if(song.creditedArtistNames!==undefined&&!structuredNames(song))return 'contributor_conflict';
  const recovered=song.artistAliasEvidence===undefined?null:recoveredArtistNames(song,request);
  if(song.artistAliasEvidence!==undefined&&!recovered)return 'artist_evidence_conflict';
  const source=recovered??structuredNames(song),right=parseRecordingTitle(request.title,{themeSuffix:true});
  const left=parseRecordingTitle(qqLanguageMarkerTitle(song,request)??song.title,{themeSuffix:true});
  // A reviewed Spotify source (spotify-reviewed-source.js) binds this exact
  // Spotify item to this exact source after fresh checks of its ID, album,
  // performers, title, duration and versions: its title is reviewed, not
  // compared. Every other source compares titles.
  const reviewed=!!recovered&&reviewedSpotifyEvidence(song);
  if(!reviewed&&(!sharedTitle(left,right)&&!neteaseDescriptiveTitleMatches(song,request,normalizeRecordingText)&&!spelledOnRelease(song,request,left,right)||conflictingWorks(left,right)
    ||soundtrackMediumConflict(song,request)))return 'title_conflict';
  const known=[...requested,...(source??[])];
  // Protect complete known names before interpreting feature separators. New
  // printed guests remain material even if omitted from a catalog artist list.
  for(const guest of [...left.guests,...right.guests]) {
    if(!creditSegmentations(guest,known).length)known.push(...splitCredits(guest,known).filter(n=>n.trim()));
  }
  const withGuests=(names,guests)=>{
    const credits=names.map(normalizeRecordingText);
    for(const raw of guests) {
      const parsed=creditSegmentations(raw,known);if(parsed.length!==1)return null;
      const counts=new Map();
      for(const name of parsed[0]) {
        counts.set(name,(counts.get(name)??0)+1);
        if(credits.filter(n=>n===name).length<counts.get(name))credits.push(name);
      }
    }
    return credits.sort();
  };
  const parsed=source?[source.map(normalizeRecordingText)]:creditSegmentations(song.artist,known);
  if(parsed.length!==1)return 'contributor_conflict';
  const a=withGuests(parsed[0],left.guests),b=withGuests(requested,right.guests);
  // App Remote exposes one artist, not the complete track credit list. Known
  // whole names and printed request guests must still occur in independent
  // source credits. Unknown flat credits remain ambiguous and are rejected by
  // creditSegmentations above; never split a known artist name to force a match.
  if(request.creditedArtistsComplete===false&&a!==null&&b!==null) {
    const remaining=[...a];
    for(const name of b) {const index=remaining.indexOf(name);if(index<0)return 'contributor_conflict';remaining.splice(index,1);}
    return null;
  }
  return a!==null&&b!==null&&JSON.stringify(a)===JSON.stringify(b)?null:'contributor_conflict';
}
const explicitVersionMarker=/\bexplicit\b/iu;
const spotifyVersionMarkers=[
  /\blive\b|演唱会|现场/iu,/\bremaster(?:ed)?\b|重制/iu,/\bdemo\b|概念版|小样/iu,
  /\bremix\b|混音/iu,/\binstrumental\b|纯音乐|器乐/iu,/\bkaraoke\b|伴奏/iu,
  /\bacoustic\b|不插电/iu,/\ba[ -]?cap(?:p)?ella\b|清唱/iu,/\bradio\s+edit\b/iu,
  /\bedit\b|剪辑版/iu,/\bclean\b/iu,explicitVersionMarker,/\bcover\b|翻唱/iu,/\breprise\b/iu
];
function spotifyAlbumVersionText(value='') {
  const album=chinese.sify(value??'').normalize('NFKC');
  // Album names are prose as well as version labels: "Live Through Tomorrow"
  // and "Cover Me" do not establish live/cover recordings. Explicit annotations,
  // version suffixes and recognized recording phrases remain material.
  const annotations=[...album.matchAll(/\(([^()]*)\)|\[([^\[\]]*)\]/gu)].map(m=>m[1]??m[2]);
  const suffix=album.split(/\s+[-–—:]\s+/u).slice(1);
  const label=/^(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|live|demo|remix|instrumental|karaoke|acoustic|a[ -]?cap(?:p)?ella|radio\s+edit|edit|clean|explicit|cover|reprise)(?:\s+(?:version|edition|sessions?|recordings?|collection))?$/iu;
  const phrases=album.match(/\blive\s+(?:at|in|from|on|recordings?|performances?)\b[^()[\]]*|\bacoustic\s+sessions?\b|演唱会|现场|重制|概念版|小样|混音|纯音乐|器乐|伴奏|不插电|清唱|剪辑版|翻唱/giu)??[];
  return [...[album,...annotations,...suffix].filter(s=>label.test(s.trim())),...phrases].join(' ');
}
const spotifyVersions=song=>{
  const title=chinese.sify(song.title??'').normalize('NFKC'),album=spotifyAlbumVersionText(song.album);
  return spotifyVersionMarkers.map(re=>re.test(title)||re.test(album));
};
// Provider display labels may add translations, but they must never erase a
// rendition or clean/explicit marker carried only in another structured field.
export function sameRecordingVersions(a,b) {
 const left=spotifyVersions(a),right=spotifyVersions(b),explicit=spotifyVersionMarkers.indexOf(explicitVersionMarker);
 // Spotify carries this edition fact as a boolean, while providers may put it
 // in the release label. A positive flag qualifies only that one marker.
 // Unknown/clean requests and contradictory source flags remain mismatches.
 if(left[explicit]!==right[explicit]) {
  const marked=left[explicit]?a:b,unmarked=left[explicit]?b:a;
  if(unmarked.explicit===true&&marked.explicit!==false)left[explicit]=right[explicit]=true;
 }
 return JSON.stringify(left)===JSON.stringify(right);
}
function spotifyMismatchReason(evaluated) {
  const reasons=evaluated.map(({match})=>['isrc_conflict','version_conflict','duration_conflict'].includes(match.reason)?match.reason:match.reason?'metadata_conflict':null);
  return ['isrc_conflict','version_conflict','duration_conflict','metadata_conflict'].find(reason=>reasons.includes(reason))??'metadata_conflict';
}
