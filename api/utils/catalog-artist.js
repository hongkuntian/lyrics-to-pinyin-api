import {parseRecordingTitle,namesLatinEdition} from './recording-title.js';
import {createHash} from 'node:crypto';
import {hasCompleteMeasuredVocalTiming} from './lyric-selection.js';
import {withDeadline} from './fetch-json.js';
import {BoundedCache} from './bounded-cache.js';
import {normalizeRecordingText as norm,normalizedAlbum,bareSoundtrackMatch,sameRecordingVersions,spotifyGateFailure} from './recording-match.js';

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
const latinTitle=s=>!han(s.title)&&/\p{Script=Latin}/u.test(s.title);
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

export function createCatalogArtistResolver({catalog,now=Date.now}) {
 const cache=new BoundedCache({limit:128,ttlMs:86400000,now});
 return async(r,{apis,signal,refresh=false,compareClock=false,duet=null})=>{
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
  if(solo.length<3||!solo.some(s=>target(s)||translate&&latinTitle(s)&&Math.abs(s.duration-r.duration)<=.5&&!spotifyGateFailure(s,r)))return [];
  const ids=solo.map(s=>s.catalog_id);
  const localized=await read('tw:'+ids.join(','),()=>catalog.localizedSongs(ids,'tw',{signal}));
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
    explicit:s.content_rating==='explicit'?true:s.content_rating==='clean'?false:null}];
  });
  const matches=joined.filter(target);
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

// Line splits may differ. Compare starts by position in the complete words,
// including repeats. A long drift on a single verse still vetoes the upgrade.
export function agreesWithTimedWords(primary,alternate) {
 const sheet=lines=>{
  const starts=new Map();let words='';
  for(const line of lines){
   const text=norm(line.text);if(!text)continue;
   if(Number.isFinite(line.timestamp))starts.set(words.length,line.timestamp);
   words+=text;
  }
  return {words,starts};
 };
 const a=sheet(primary),b=sheet(alternate);
 if(!a.words||a.words!==b.words)return false;
 const shared=[...a.starts.keys()].filter(k=>b.starts.has(k));
 if(shared.length<8||shared[0]!==0||shared.at(-1)<a.words.length*.75)return false;
 const errors=shared.map(k=>Math.abs(a.starts.get(k)-b.starts.get(k))).sort((x,y)=>x-y);
 return errors.at(-1)<=2&&errors[Math.ceil(errors.length*.9)-1]<=1;
}

// A small duration discrepancy may enter the comparison. It can never
// supply the first clock, even when the artist is otherwise certain.
export function tightClock(song,r) {
 return song.source==='qq'?song.duration===Math.floor(r.duration):Math.abs(song.duration-r.duration)<=.5;
}
export function catalogUpgrade(reference,extra,r) {
 if(!extra)return false;
 if(extra.song.artistAliasEvidence?.catalog?.duet) {
  // The catalog independently identifies the recording down to the
  // featured credit and a 50 ms clock. Never borrow line-only text.
  if(!tightClock(extra.song,r)||!hasCompleteMeasuredVocalTiming(extra))return false;
  if(!reference||!hasCompleteMeasuredVocalTiming(reference))return true;
 }
 if(!reference)return tightClock(extra.song,r);
 return agreesWithTimedWords(reference.lyrics.lines,extra.lyrics.lines);
}
