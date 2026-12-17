import {agreesWithTimedWords,agreesAfterReferenceCheck} from './lyric-alignment.js';
import {validArtistIdentity} from './artist-identities.js';
import {parseRecordingTitle,namesLatinEdition,describedMedia,mediumKind} from './recording-title.js';
import {createHash} from 'node:crypto';
import {hasCompleteMeasuredVocalTiming} from './lyric-selection.js';
import {withDeadline} from './fetch-json.js';
import {BoundedCache} from './bounded-cache.js';
import {alternateTitleSpelling} from './title-spelling.js';
import {normalizeRecordingText as norm,normalizedAlbum,bareSoundtrackMatch,qqThemeRelease,qqSoundtrackOfSingle,qqThemeCredit,matchesQQThemeSubtitle,sameRecordingVersions,spotifyGateFailure,sameReleaseLabel} from './recording-match.js';

// An independent catalog can bridge spellings. It does not attest to Spotify
// playback. Each provider must still name the singer on the requested track.
const numeric=id=>typeof id==='string'&&/^[1-9]\d{0,19}$/.test(id);
const text=s=>typeof s==='string'&&s.length>0&&s.length<=512&&!/\p{C}/u.test(s);
const han=s=>text(s)&&/\p{Script=Han}/u.test(s);
const distinct=xs=>new Set(xs).size;
export const canCheckCatalogArtist=r=>r?.recordingProvider==='spotify'&&r.creditedArtistIDs?.length===1&&r.creditedArtistNames?.length===1
 &&/^[A-Za-z0-9]{22}$/.test(r.creditedArtistIDs[0])&&text(r.artist)&&r.artist===r.creditedArtistNames[0]
 &&/^[\p{Script=Latin}\p{M} .'-]+$/u.test(r.artist)&&han(r.title)&&text(r.album);
const same=(a,b)=>text(a)&&text(b)&&norm(a)&&norm(a)===norm(b);
const release=(a,b)=>text(a)&&text(b)&&normalizedAlbum(a)&&normalizedAlbum(a)===normalizedAlbum(b);
// QQ release labels can also number an episode, place a soundtrack's medium
// or repeat a live marker differently (sameReleaseLabel). As in QQ identity
// admission, NetEase keeps the exact album.
const providerRelease=(song,r)=>song.source==='qq'?sameReleaseLabel(song,r):release(song.album,r.album);
// The played title or a same-reading spelling of it (title-spelling.js). Only
// for a row a caller also holds to the played release and a tight clock.
const spelled=(a,b)=>same(a,b)||text(a)&&text(b)&&alternateTitleSpelling(a,b);
const edition=/\b(?:uncut|cut|extended|unedited|alternative|alternate|unplugged|edition|edition[0-9]+|version|studio|original|live|concert|bonus|deluxe|expanded|special|singles?|ep|demo|acoustic|remix|mix|remaster(?:ed)?|karaoke|instrumental|cover|edit|soundtrack|ost|explicit|clean|mono|stereo|tour|vol|part|disc|album|collection|anniversary)\b/i;
export function bilingualRelease(album,requested) {
 if(!text(album)||!han(requested))return false;
 const parts=requested.normalize('NFKC').match(/^([^()]+?)\s*\(([A-Za-z][A-Za-z '’-]{2,79})\)$/u);
 return !!parts&&han(parts[1])&&!namesLatinEdition(parts[2])&&!edition.test(parts[2])&&release(album,parts[1].trim());
}
const matchesTarget=(s,r)=>same(s.title,r.title)&&(release(s.album,r.album)||bilingualRelease(s.album,r.album))
 &&Math.abs(s.duration-r.duration)<=.5&&!spotifyGateFailure(s,r);
// An incomplete Spotify credit can omit a guest printed in the catalog title.
// The guest is a recording constraint, never an alias for the principal artist.
export function catalogDuet(s,r) {
 if(!canCheckCatalogArtist(r)||r.creditedArtistsComplete!==false||s.source!=='qq'||!numeric(s.id)
   ||s.creditedArtistNames?.length!==2||!s.creditedArtistNames.every(han)||s.artist!==s.creditedArtistNames.join(' & ')
   ||same(...s.creditedArtistNames)||s.creditedArtistIDs?.length!==2||!s.creditedArtistIDs.every(numeric)
   ||s.creditedArtistMIDs?.length!==2||!s.creditedArtistMIDs.every(mid)
   ||distinct(s.creditedArtistIDs)!==2||distinct(s.creditedArtistMIDs)!==2
   ||!same(s.title,r.title)||!release(s.album,r.album)||!tightClock(s,r)||spotifyGateFailure(s,r))return null;
 return {id:s.id,name:s.creditedArtistNames[0],artistID:s.creditedArtistIDs[0],artistMID:s.creditedArtistMIDs[0],guest:s.creditedArtistNames[1],
  guestID:s.creditedArtistIDs[1],guestMID:s.creditedArtistMIDs[1]};
}
// An early measured reply can cancel QQ discovery. Its verified profile
// can supply a query spelling only. QQ still has to prove both performers.
export function featuredSearchHint(s,r,name) {
 const guest=s?.creditedArtistNames?.[1];
 if(s?.source!=='netease'||r.creditedArtistsComplete!==false||!han(name)||!han(guest)
   ||s.creditedArtistNames.length!==2||s.creditedArtistNames[0]!==r.artist||s.artist!==[name,guest].join(' & ')
   ||!same(s.title,r.title)||!release(s.album,r.album)||!tightClock(s,r)||spotifyGateFailure(s,r))return null;
 return {name,guest};
}
function matchesFeature(s,r,d) {
 if(!d||!same(s.artist,r.artist)||!release(s.album,r.album)||Math.abs(s.duration-r.duration)>.05
   ||spotifyGateFailure(s,r)||!text(s.title))return false;
 const parsed=parseRecordingTitle(s.title);
 return !parsed.malformedAnnotations&&parsed.rules.length===1&&parsed.rules[0]==='guest_credit'
  &&parsed.guests.length===1&&same(parsed.guests[0],d.guest)&&same(parsed.title,r.title);
}
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'
 ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const signature=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const mid=id=>typeof id==='string'&&/^\d{3}[A-Za-z0-9]{11}$/.test(id);
const endpoint=(s,p)=>s.creditedArtistNames?.length===1&&s.artist===s.creditedArtistNames[0]
 &&s.creditedArtistIDs?.length===1&&numeric(s.creditedArtistIDs[0])&&numeric(s.id)
 &&(p!=='qq'||s.creditedArtistMIDs?.length===1&&mid(s.creditedArtistMIDs[0]))
 ?{id:s.creditedArtistIDs[0],mid:s.creditedArtistMIDs?.[0]??null,name:s.artist}:null;

function commonSurname(a,b) {
 const surname=name=>text(name)&&/^[\p{Script=Latin}]+(?: [\p{Script=Latin}]+)+$/u.test(name)&&name.split(' ').at(-1);
 const last=surname(a);
 return last&&last.length>=2&&same(last,surname(b));
}
function validVotes(link,source,anchor) {
 const {performer,votes}=link??{};
 return numeric(performer?.id)&&han(performer.name)&&same(performer.name,anchor.native)
  &&(source==='qq'?mid(performer.mid):source==='netease'&&performer.mid===null)
  &&Array.isArray(votes)&&votes.length===2&&votes.every(v=>numeric(v?.appleID)&&numeric(v.providerID)
    &&v.appleID!==anchor.catalog_id&&text(v.title)&&v.title!==norm(anchor.title)&&text(v.isrc)&&v.isrc!==anchor.isrc)
  &&['appleID','providerID','title','isrc'].every(k=>votes[0][k]!==votes[1][k]);
}
// A snapshot stays with the server-side evidence. Recheck each binding
// after a JSONB round trip. Never take a link from a client field.
export function verifiedCatalogLink(v,r,provider) {
 const c=v?.catalog;
 if(!canCheckCatalogArtist(r)||c?.version!==1||v.fingerprint!==signature(c))return null;
 const {spotifyID,spotifyName,anchor,providers}=c;
 if(spotifyID!==r.creditedArtistIDs[0]||spotifyName!==r.artist||!numeric(anchor?.catalog_id)
   ||!numeric(anchor.artistID)||!text(anchor.isrc)
   ||(c.duet?provider!=='qq'||r.creditedArtistsComplete!==false||!matchesFeature(anchor,r,c.duet)
      ||!same(c.duet.name,anchor.native)||c.compareClock!==false:!matchesTarget(anchor,r))
   ||!validVotes(providers?.[provider],provider,anchor))return null;
 // A query can return a different given name. Never infer an alias from a
 // surname. Require a near-exact target clock and independent corroboration
 // of the same native performer on both services for this one recording.
 if(!same(anchor.artist,r.artist)&&(!commonSurname(anchor.artist,r.artist)
   ||Math.abs(anchor.duration-r.duration)>.05||!release(anchor.album,r.album)
   ||!validVotes(providers.qq,'qq',anchor)||!validVotes(providers.netease,'netease',anchor)))return null;
 const {performer,votes}=providers[provider];
 if(c.duet&&(performer.id!==c.duet.artistID||performer.mid!==c.duet.artistMID
   ||votes.some(v=>v.title===norm(r.title)||v.providerID===c.duet.id)))return null;
 return {spotifyID,spotifyName,nativeName:performer.name,[provider+'ID']:performer.id,
  ...(provider==='qq'?{qqMID:performer.mid}:{}),catalog:c,fingerprint:v.fingerprint};
}

// Storefronts may translate both fields. Keep title and album together and
// count the underlying item once, including when excluding the played song.
const baseTitle=title=>norm(parseRecordingTitle(title,{themeSuffix:true}).title);
const latinLabel=value=>text(value)&&!han(value)&&/\p{Script=Latin}/u.test(value);
const latinTitle=s=>latinLabel(s.title);
function storefrontLabels(s,local,translate) {
 const labels=[{title:s.title,album:s.album}];
 if(translate&&latinTitle(s)&&han(local.title)&&text(local.album)&&sameRecordingVersions(s,local)
    &&(!s.artist_ids?.length||s.artist_ids.length===1&&s.artist_ids[0]===local.artist_ids[0])
    &&(!s.content_rating||!local.content_rating||s.content_rating===local.content_rating)
    &&[s,local].every(row=>{
      const p=parseRecordingTitle(row.title,{themeSuffix:true});
      return !p.malformedAnnotations&&!p.guests.length;
    }))
   labels.push({title:local.title,album:local.album});
 return labels;
}
function corroborate(r,anchor,others,provider,rows,duet) {
 const votes=[],seen=new Set([baseTitle(r.title),...anchor.labels.map(l=>baseTitle(l.title))]);
 const soundtrack=!duet&&same(anchor.artist,r.artist);
 for(const s of others) {
  const titles=s.labels.map(l=>baseTitle(l.title));
  if(titles.some(t=>!t||seen.has(t))||s.isrc===anchor.isrc||s.catalog_id===anchor.catalog_id)continue;
  if(duet&&(parseRecordingTitle(s.title).guests.length||same(parseRecordingTitle(s.title).title,r.title)))continue;
  // Some QQ durations round up. Only supporting releases for duets may do this.
  const hits=rows.filter(x=>(duet?x.id!==duet.id&&Number.isInteger(x.duration)&&Math.abs(x.duration-s.duration)<1
      :provider==='qq'?x.duration===Math.floor(s.duration):Math.abs(x.duration-s.duration)<=.5)
   &&(!x.isrc||x.isrc===s.isrc)&&sameRecordingVersions(x,s)
   &&s.labels.some(l=>same(x.title,l.title)&&release(x.album,l.album)||soundtrack&&bareSoundtrackMatch(x,l)));
  const ids=hits.map(h=>endpoint(h,provider));
  if(!ids.length||ids.includes(null)||distinct(ids.map(x=>JSON.stringify(x)))!==1)continue;
  if(!same(ids[0].name,anchor.native))return null;
  for(const title of titles)seen.add(title);
  votes.push({who:ids[0],fact:{appleID:s.catalog_id,providerID:hits[0].id,title:titles[0],isrc:s.isrc}});
 }
 if(votes.length<2||distinct(votes.map(x=>JSON.stringify(x.who)))!==1)return null;
 return {performer:votes[0].who,votes:votes.slice(0,2).map(v=>v.fact)};
}

// Two language labels on the *same recording* are stronger evidence than a
// search hit. This does not identify the artist on any other recording.
const recordingLabel=s=>({id:s.catalog_id,isrc:s.isrc,title:s.title,album:s.album,artist:s.artist,
 duration:s.duration,explicit:s.content_rating==='explicit'?true:s.content_rating==='clean'?false:null});
const oneArtist=s=>s.artist_ids?.length===1&&numeric(s.artist_ids[0])&&s.artist_entities?.length===1
 &&s.artist_entities[0].id===s.artist_ids[0]&&same(s.artist,s.artist_entities[0].name);
function creditMatches(name,r,identity) {
 if(same(name,r.artist))return true;
 // A different romanization needs a public alias for the Spotify ID. A
 // family-name reversal may reorder two whole tokens, never initials.
 const words=name?.match(/^([a-z]{2,}) ([a-z]{2,})$/i);
 return !!(words&&r.artist.toLowerCase()===(words[2]+' '+words[1]).toLowerCase()
   ||validArtistIdentity(identity)&&identity.spotifyArtistID===r.creditedArtistIDs[0]
     &&[name,r.artist].every(n=>identity.names.some(a=>same(n,a))));
}
// For one exact release, the Spotify ID can attest the native label
// directly. If the observed Latin credit is absent too, require a complete
// public mononym and the other token in a public two-part name.
function nativeCredit(english,r,identity,native) {
 if(!validArtistIdentity(identity)||identity.spotifyArtistID!==r.creditedArtistIDs[0]
   ||!same(english.title,r.title)||!release(english.album,r.album)
   ||!latinLabel(english.artist)||!identity.names.some(name=>han(name)&&(native===undefined||same(name,native))))return false;
 const known=name=>identity.names.some(n=>same(n,name));
 if(known(r.artist))return true;
 const parts=r.artist.match(/^([a-z]{2,}) ([a-z]{2,})$/i);
 return !!parts&&parts[1].toLowerCase()===english.artist.toLowerCase()
  &&identity.names.some(name=>name.toLowerCase()===english.artist.toLowerCase())
  &&identity.names.some(name=>/^[a-z]{2,} [a-z]{2,}$/i.test(name)&&same(name.split(' ')[0],parts[2]));
}
// An unchanged title can still have a translated album on the same
// bilingual catalog item. Never mix the two storefronts' release fields.
const translatedAlbum=(s,r)=>same(s.artist,r.artist)&&same(s.title,r.title)&&han(r.album)
 &&latinLabel(s.album);
function isExactRecording(c,r) {
 const {english,native,identity}=c;
 return canCheckCatalogArtist(r)&&c.spotifyID===r.creditedArtistIDs[0]&&c.spotifyName===r.artist
  &&numeric(c.artistID)&&numeric(english.id)&&english.id===native.id&&text(english.isrc)&&english.isrc===native.isrc
  &&han(native.artist)&&c.nativeName===native.artist
  &&(creditMatches(english.artist,r,identity)||nativeCredit(english,r,identity,native.artist))
  &&same(native.title,r.title)&&release(native.album,r.album)
  &&(same(english.title,r.title)&&release(english.album,r.album)||latinTitle(english)&&text(english.album)||translatedAlbum(english,r))
  &&!spotifyGateFailure(english,native)&&[english,native].every(s=>{
   const parsed=parseRecordingTitle(s.title,{themeSuffix:true});
   return !parsed.malformedAnnotations&&!parsed.guests.length&&Math.abs(s.duration-r.duration)<=.05&&!spotifyGateFailure(s,r);
  });
}
// A different catalog album is a search lead only. Both labels must name
// that same release. The provider must confirm it or its soundtrack. Never
// substitute this album for the playback album in the ordinary recording gates.
function comparisonRelease(c,r) {
 const {english,native}=c;
 return r.creditedArtistsComplete===false&&same(english.artist,r.artist)&&same(english.title,r.title)
  &&release(english.album,native.album)&&!release(native.album,r.album)
  &&[english,native].every(s=>!spotifyGateFailure(s,r))
  &&isExactRecording(c,{...r,album:native.album});
}
function localizedRecording(songs,localized,r,identities,compareAlbums) {
 const exact=[],other=[];
 for(const us of songs) {
  const labels=localized.filter(s=>s.catalog_id===us.catalog_id);
  const names=labels.filter(s=>han(s.artist)),latin=labels.filter(s=>same(s.artist,us.artist));
  if(names.length!==1||latin.length!==1||labels.length!==2||!labels.every(oneArtist))continue;
  const [native]=names,[english]=latin;
  if(us.artist_ids?.length&&(us.artist_ids.length!==1||us.artist_ids[0]!==native.artist_ids[0])
    ||english.artist_ids[0]!==native.artist_ids[0]||!same(us.title,english.title)||!release(us.album,english.album)
    ||us.isrc!==english.isrc||Math.abs(us.duration-english.duration)>.05||spotifyGateFailure(recordingLabel(us),recordingLabel(english))
    ||spotifyGateFailure(recordingLabel(us),r))continue;
  const identity=!creditMatches(us.artist,r)&&identities.find(v=>creditMatches(us.artist,r,v)||nativeCredit(english,r,v,native.artist));
  const c={version:1,kind:'localized-recording',spotifyID:r.creditedArtistIDs[0],spotifyName:r.artist,artistID:native.artist_ids[0],
   nativeName:native.artist,english:recordingLabel(english),native:recordingLabel(native),
   ...(identity?{identity}:{})};
  if(isExactRecording(c,r))exact.push(c);
  else if(compareAlbums&&comparisonRelease(c,r))other.push({...c,kind:'comparison-recording'});
 }
 // Reissues can have several song IDs. Never split a tie between singers
 // or recordings by search order.
 const matches=exact.length?exact:other;
 if(!matches.length||distinct(matches.map(c=>JSON.stringify([c.artistID,norm(c.nativeName),c.native.isrc])))!==1)return null;
 if(!exact.length&&distinct(other.map(c=>normalizedAlbum(c.native.album)))!==1)return null;
 const catalog=matches[0];
 return {nativeName:catalog.nativeName,catalog,fingerprint:signature(catalog)};
}
// A single may put the work in its release title, or the soundtrack
// may carry the work instead of repeating the theme caption on the song.
// This is a comparison lead only, never direct recording admission.
function soundtrackListing(song,r,c) {
 const single=release(c.native.album,r.title)&&same(song.title,r.title);
 const label=single?{title:r.album,album:r.album}:c.native;
 if((!single&&!release(song.album,label.album))||!bareSoundtrackMatch(song,label))return false;
 const parsed=parseRecordingTitle(label.title,{themeSuffix:true}),media=describedMedia(parsed);
 if(parsed.descriptions.length!==1||media.works.size!==1||media.both.size||media.workless.size)return false;
 const [[work,kinds]]=media.works;
 if(kinds.size!==1||single&&!kinds.has(mediumKind(normalizedAlbum(song.album).slice(work.length))))return false;
 if(!song.subtitle)return true;
 // A fresh QQ subtitle cannot contradict the title. A promotional
 // album caption can describe a different use of that same recording.
 if(!text(song.subtitle))return false;
 if(!single) {
  const credit=qqThemeCredit(parsed);
  return !!credit&&matchesQQThemeSubtitle(song.subtitle,credit);
 }
 const subtitle=parseRecordingTitle(song.title+' ('+song.subtitle+')',{themeSuffix:true});
 const other=describedMedia(subtitle);
 return !subtitle.malformedAnnotations&&subtitle.descriptions.length===1&&other.works.size===1
  &&!other.both.size&&!other.workless.size&&other.works.get(work)?.has([...kinds][0]);
}
// An exact bilingual catalog recording can also identify a provider's
// bare title on the very same album. Only the post-miss detail read may
// request this check. Rebuild it on reopen, including any QQ subtitle.
export function missingRecordingCredit(v,r) {
 if(v?.catalog?.kind!=='localized-recording'||v.fingerprint!==signature(v.catalog)||!isExactRecording(v.catalog,r))return null;
 const catalog={...v.catalog,afterMiss:true};
 return {catalog,fingerprint:signature(catalog)};
}
export function missingRelease(song,r) {
 if(r.creditedArtistsComplete!==false||!providerRelease(song,r))return false;
 const parsed=parseRecordingTitle(r.title,{themeSuffix:true});
 if(!parsed.descriptions.length) {
  if(!same(song.title,r.title))return false;
  const credit=parsed.title.match(/\((《[^《》()]+》[^()]+曲)\)$/u);
  return !credit||!song.subtitle||same(song.subtitle,credit[1]);
 }
 if(parsed.descriptions.length!==1||parsed.guests.length||parsed.malformedAnnotations)return false;
 const full=same(song.title,r.title),role=qqThemeCredit(parsed);
 if(!full&&!same(song.title,parsed.title))return false;
 if(song.source==='qq'&&song.subtitle)return same(song.subtitle,parsed.descriptions[0])||!!role&&matchesQQThemeSubtitle(song.subtitle,role);
 return full||song.source==='netease'&&!!role&&Math.abs(song.duration-r.duration)<=.05;
}
export function localizedRecordingMatches(v,song,r,{compareRelease=false,pendingSubtitle=false}={}) {
 const c=v?.catalog;
 if(c?.version!==1||v.fingerprint!==signature(c))return false;
 if(c.kind==='comparison-recording') {
  if(!compareRelease||!['qq','netease'].includes(song.source)||!comparisonRelease(c,r)
    ||!(same(song.title,r.title)&&release(song.album,c.native.album)||soundtrackListing(song,r,c)))return false;
 } else if(c.kind!=='localized-recording'||!isExactRecording(c,r))return false;
 return same(song.artist,c.nativeName)&&song.creditedArtistNames?.length===1&&song.artist===song.creditedArtistNames[0]
  &&(c.afterMiss?missingRelease(song,r):compareRelease||spelled(song.title,r.title)&&providerRelease(song,r)
    ||song.source==='qq'&&(bareSoundtrackMatch(song,r,{localized:true})||qqThemeRelease(song,r,{pendingSubtitle})
      ||qqSoundtrackOfSingle(song,r,{pendingSubtitle})))
  &&tightClock(song,r)&&!spotifyGateFailure(song,r)
  &&[c.native,c.english].every(s=>!spotifyGateFailure(song,s));
}

export function createCatalogArtistResolver({catalog,now=Date.now}) {
 const cache=new BoundedCache({limit:128,ttlMs:86400000,now});
 return async(r,{apis,signal,refresh=false,compareClock=false,compareAlbums=false,duet=null,onLocalizedCredit,identities=[]})=>{
  if(!catalog?.localizedSongs||!canCheckCatalogArtist(r))return [];
  const providers=apis.filter(a=>a.name==='QQMusicAPI'||a.name==='NeteaseAPI');
  if(!providers.length)return [];
  const key=JSON.stringify([r.creditedArtistIDs[0],r.artist]);
  async function read(suffix,load) {
   signal.throwIfAborted();
   const hit=!refresh&&cache.get(key+suffix);
   if(hit)return hit;
   const value=await load();signal.throwIfAborted();
   if(value.length)cache.set(key+suffix,value);
   return value;
  }
  // Search results often omit the artist relationship. Join only an exact
  // catalog song ID, ISRC and clock across storefronts before reading names.
  const releases=await read('artist',()=>catalog.search(r.artist,'us',{signal}));
  const target=s=>duet?matchesFeature(s,r,duet):matchesTarget(s,r);
  const songs=releases.some(target)?releases:
   [...releases,...await read('title:'+r.title,()=>catalog.search(r.title+' '+r.artist,'us',{signal}))];
  // If the submitted name is missing, the artist-only search must be
  // unanimous and already contain the target. No title-only alias guesses.
  const alias=!duet&&releases.length>=3&&releases.every(s=>s.artist===releases[0].artist)
    &&commonSurname(releases[0].artist,r.artist)&&releases.some(s=>matchesTarget(s,r));
  const credit=alias?releases[0].artist:r.artist;
  const solo=[...new Map(songs.filter(s=>same(s.artist,credit)&&numeric(s.catalog_id)&&text(s.isrc)
    &&text(s.title)&&text(s.album)&&Number.isFinite(s.duration)&&s.duration>0).map(s=>[s.catalog_id,s])).values()];
  // A translated target must already have the exact submitted credit and
  // a plausible US recording. Never broaden the surname or guest paths.
  const translate=!duet&&!alias;
  const canVote=solo.length>=3&&solo.some(s=>target(s)||translate&&latinTitle(s)&&Math.abs(s.duration-r.duration)<=.5&&!spotifyGateFailure(s,r));
  const possible=onLocalizedCredit&&!duet?songs.filter(s=>numeric(s.catalog_id)&&text(s.isrc)&&text(s.artist)&&text(s.title)
    &&Math.abs(s.duration-r.duration)<=.05&&(target(s)||latinTitle(s)||translatedAlbum(s,r)
      ||compareAlbums&&same(s.artist,r.artist)&&same(s.title,r.title)&&!spotifyGateFailure(s,r))
    &&(creditMatches(s.artist,r)||identities.some(v=>creditMatches(s.artist,r,v)||nativeCredit(s,r,v)))):[];
  const ids=[...new Set([...(canVote?solo:[]),...possible].map(s=>s.catalog_id))];
  const localized=ids.length?await read('tw:'+ids.join(','),()=>catalog.localizedSongs(ids,'tw',{signal})):[];
  const direct=localizedRecording(possible,localized,r,identities,compareAlbums);
  if(direct)onLocalizedCredit(direct);

  // US search can miss the release or return an ID unavailable in Taiwan.
  // Search once in the native storefront. Only its two detail labels can
  // attest the name, and only for this recording. Never seed artist votes.
  async function regionalCredit() {
   if(!onLocalizedCredit||direct||duet||alias||localized.some(target))return [];
   const rows=await read('tw-title:'+r.title,()=>catalog.search(r.title+' '+r.artist,'tw',{signal}));
   const hits=rows.filter(s=>same(s.title,r.title)&&release(s.album,r.album)&&Math.abs(s.duration-r.duration)<=.05);
   if(hits.length!==1)return [];
   const [hit]=hits;
   if(!numeric(hit.catalog_id)||!text(hit.isrc)||!han(hit.artist)||spotifyGateFailure(recordingLabel(hit),r))return [];
   const labels=await read('tw:'+hit.catalog_id,()=>catalog.localizedSongs([hit.catalog_id],'tw',{signal}));
   const english=labels.find(s=>s.catalog_id===hit.catalog_id&&same(s.artist,r.artist));
   const credit=english&&localizedRecording([english],labels,r,[],false);
   if(!credit||!same(credit.nativeName,hit.artist))return [];
   const {native,artistID}=credit.catalog;
   const agrees=s=>s.isrc===native.isrc&&Math.abs(s.duration-native.duration)<=.05
    &&(!s.artist_ids?.length||s.artist_ids.length===1&&s.artist_ids[0]===artistID)
    &&!spotifyGateFailure(recordingLabel(s),native)&&!spotifyGateFailure(recordingLabel(s),r);
   const sameRelease=s=>same(s.artist,r.artist)&&same(s.title,r.title)&&release(s.album,r.album)
    &&Math.abs(s.duration-r.duration)<=.5;
   if(agrees(hit)&&songs.filter(sameRelease).every(agrees))onLocalizedCredit(credit);
   return [];
  }
  if(!canVote)return regionalCredit();
  const joined=solo.flatMap(s=>{
   const local=localized.filter(t=>t.catalog_id===s.catalog_id&&t.isrc===s.isrc&&Math.abs(t.duration-s.duration)<=.5
    &&t.artist_ids?.length===1&&numeric(t.artist_ids[0])&&t.artist_entities?.length===1
    &&t.artist_entities[0].id===t.artist_ids[0]&&same(t.artist,t.artist_entities[0].name)
    &&(duet?same(t.artist,r.artist)||same(t.artist,duet.name):han(t.artist)));
   // Storefront languages can render a guest in different scripts on the
   // same item. Count the artist relationship, never the number of labels.
   if(duet?distinct(local.map(t=>t.artist_ids[0]))!==1:local.length!==1)return [];
   const labels=storefrontLabels(s,local[0],translate);
   const match=labels.find(label=>target({...s,...label}));
   return [{...s,...match,labels,artistID:local[0].artist_ids[0],native:duet?.name??local[0].artist_entities[0].name,
    explicit:recordingLabel(s).explicit??recordingLabel(local[0]).explicit}];
  });
  const matches=joined.filter(target);
  if(!matches.length)return regionalCredit();
  if(matches.length!==1||distinct(joined.map(s=>s.artistID))!==1)return [];
  const anchor=matches[0],others=joined.filter(s=>s.artistID===anchor.artistID&&same(s.native,anchor.native)&&!same(s.title,r.title));
  if(others.length<2||(!same(anchor.artist,r.artist)&&Math.abs(anchor.duration-r.duration)>.05))return [];
  const sources=duet?providers.filter(api=>api.name==='QQMusicAPI'):providers;
  const links=await Promise.allSettled(sources.map(async api=>{
   const provider=api.name==='QQMusicAPI'?'qq':'netease';
   const rows=await read(provider+anchor.artistID+':'+anchor.native,()=>withDeadline(child=>provider==='qq'
    ?api.searchLyrics(anchor.native,{signal:child}):api.searchArtistReleases(anchor.native,{signal:child}),3200,signal));
   let verifiedDuet;
   if(duet) {
    const candidates=rows.map(row=>catalogDuet(row,r)).filter(Boolean);
    if(candidates.length!==1||Object.keys(duet).some(k=>duet[k]!==candidates[0][k]))return [provider,null];
    verifiedDuet=candidates[0];
   }
   const votes=corroborate(r,anchor,others,provider,rows,verifiedDuet);
   if(verifiedDuet&&(votes?.performer.id!==verifiedDuet.artistID||votes.performer.mid!==verifiedDuet.artistMID))return [provider,null];
   return [provider,votes,verifiedDuet];
  }));
  signal.throwIfAborted();
  const confirmed=links.flatMap(v=>v.value?.[1]?[v.value]:[]);
  const observations=Object.fromEntries(confirmed);
  const verifiedDuet=confirmed[0]?.[2];
  const {catalog_id,artistID,artist,native,title,album,duration,isrc,explicit}=anchor;
  const proof={version:1,spotifyID:r.creditedArtistIDs[0],spotifyName:r.artist,providers:observations,...(duet?{duet:verifiedDuet,compareClock:false}:{compareClock}),
    anchor:{catalog_id,artistID,artist,native,title,album,duration,isrc,explicit}};
  return Object.keys(observations).map(p=>verifiedCatalogLink({catalog:proof,fingerprint:signature(proof)},r,p)).filter(Boolean);
 };
}

// A small duration discrepancy may enter the comparison. It can never
// supply the first clock, even when the artist is otherwise certain.
export function tightClock(song,r) {
 return song.source==='qq'?song.duration===Math.floor(r.duration):Math.abs(song.duration-r.duration)<=.5;
}
export function catalogUpgrade(reference,extra,r,credit) {
 if(!extra)return false;
 if(extra.song.artistAliasEvidence?.catalog?.duet) {
  // The catalog independently identifies the recording down to the
  // featured credit and a 50 ms clock. Never borrow line-only text.
  if(!tightClock(extra.song,r)||!hasCompleteMeasuredVocalTiming(extra))return false;
  if(!reference||!hasCompleteMeasuredVocalTiming(reference))return true;
 }
 if(!reference)return tightClock(extra.song,r);
 // The exact recording in two catalog languages and a complete provider
 // clock can correct imprecise line timestamps. Never relax the comparison
 // against measured cues, or when the provider clock needs a wider allowance.
 const lineReference=!!credit&&!reference.lyrics.lines.some(line=>line.vocalTiming)
  &&localizedRecordingMatches(credit,extra.song,r)&&hasCompleteMeasuredVocalTiming(extra);
 return agreesWithTimedWords(reference.lyrics.lines,extra.lyrics.lines,{lineReference});
}

// Inspect only results returned by this catalog retry. A second source can
// confirm a repeated phrase, but cannot supply any part of the answer.
export function recoverCatalogTiming(reference,attempts,r,credit) {
 if(!credit||reference?.song?.source!=='lrclib'||reference.lyrics.partial
   ||reference.lyrics.lines.some(l=>l.vocalTiming))return null;
 const eligible=attempts.filter(({song,lyrics})=>['qq','netease'].includes(song.source)
  &&!lyrics.partial&&!lyrics.timingSource?.corroboration&&!song.artistAliasEvidence?.catalog?.duet
  &&localizedRecordingMatches(credit,song,r));
 const measured=eligible.filter(hasCompleteMeasuredVocalTiming);
 if(measured.length!==1)return null;
 const [candidate]=measured;
 const other=eligible.find(v=>v.song.source!==candidate.song.source);
 return agreesAfterReferenceCheck(reference.lyrics.lines,candidate.lyrics.lines,other?.lyrics.lines)?candidate:null;
}
