import {editionDetails,sameDescriptors} from './recording-edition.js';
import {localizedRecordingMatches,verifiedCatalogLink,bilingualRelease,tightClock,catalogDuet} from './catalog-artist.js';
import {createRequire} from 'node:module';
import {normalizeRecordingText,normalizedAlbum,sameIdentityAlbum,bareSoundtrackMatch,qqThemeRelease,qqSoundtrackOfSingle,sameRecordingVersions,recordingScore} from './recording-match.js';
import {BILINGUAL_ARTIST_POLICY} from './bilingual-artist-policy.js';
import {parseRecordingTitle} from './recording-title.js';
import {simplifyRecordingScript} from './recording-script.js';
import {validArtistIdentity} from './artist-identities.js';
import {alternateTitleSpelling} from './title-spelling.js';
import {SPOTIFY_REVIEWED_SOURCE_CAPABILITY,recoveredReviewedSpotifyNames} from './spotify-reviewed-source.js';
import {ARTIST_DISCOVERY_CAPABILITY,recoveredDiscoveryNames,validDiscoveryIdentity} from './artist-discovery.js';

export const SPOTIFY_ARTIST_LINK_POLICY='spotify-provider-artist-link-1';
export const ARTIST_ALIAS_RECOVERY_POLICY='artist-alias-recovery-1';
// Evidence from the reviewed Spotify source registry; `recoveredArtistNames`
// still has to verify it against the request and the fresh source.
export const reviewedSpotifyEvidence=song=>song?.artistAliasEvidence?.policy===SPOTIFY_REVIEWED_SOURCE_CAPABILITY;
export const ARTIST_ID_ALIAS_POLICY='artist-id-alias-recovery-1';
export const QQ_ARTIST_ID_ALIAS_POLICY='artist-id-qq-alias-recovery-1';
const text=value=>typeof value==='string'&&value.trim().length>0&&value.length<=512&&!/\p{C}/u.test(value);
const positiveID=value=>/^[1-9]\d{0,19}$/.test(String(value));
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
// PostgreSQL JSONB reorders object keys. Evidence compares canonical values,
// while array order (including performer boundaries) remains significant.
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const latin=value=>text(value)&&/^[\p{Script=Latin}\p{M}\s,\p{Dash_Punctuation}]+$/u.test(value)
  ?value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu,'').replace(/\p{Dash_Punctuation}/gu,'-').toLowerCase().trim():null;
const sensitive=/\b(?:feat|ft|featuring|with|live|cover|remix|demo|version|band|orchestra|choir)\b/iu;

// These are explicit personal-name representations, not a token-sort or edit
// distance permission. Short names, changed letters and mixed scripts abstain.
export function artistAliasRule(a,b) {
  if(!text(a)||!text(b))return null;
  if(normalizeRecordingText(a)===normalizeRecordingText(b))return 'exact';
  const left=latin(a),right=latin(b);
  if(!left||!right||sensitive.test(left)||sensitive.test(right))return null;
  if(normalizeRecordingText(left)===normalizeRecordingText(right))return 'latin_diacritics';
  for(const [normal,inverted] of [[left,right],[right,left]]) {
    const ordered=normal.match(/^([a-z]{2,}(?:-[a-z]{2,})?)\s+([a-z]{2,})$/u);
    const comma=inverted.match(/^([a-z]{2,}),\s*([a-z]{2,}(?:-[a-z]{2,})?)$/u);
    if(ordered&&comma&&ordered[1]===comma[2]&&ordered[2]===comma[1])return 'comma_name_order';
    const givenFirst=normal.match(/^([a-z]{2,}-[a-z]{2,})\s+([a-z]{2,})$/u);
    const familyFirst=inverted.match(/^([a-z]{2,})\s+([a-z]{2,}-[a-z]{2,})$/u);
    if(givenFirst&&familyFirst&&givenFirst[1]===familyFirst[2]&&givenFirst[2]===familyFirst[1])return 'hyphenated_name_order';
    const separated=normal.match(/^([a-z]{2,})\s+([a-z]{2,}-[a-z]{2,})$/u);
    const joined=inverted.match(/^([a-z]{4,})\s+([a-z]{2,})$/u);
    if(separated&&joined&&separated[1]===joined[2]&&separated[2].replace('-','')===joined[1])return 'hyphenated_name_order';
  }
  return null;
}
const requestSignature=request=>({itemID:request.recordingItemID,title:request.title,album:request.album,
  duration:request.duration,artists:request.creditedArtistNames,...(request.creditedArtistIDs?{artistIDs:request.creditedArtistIDs}:{}),isrc:request.isrc??null,explicit:request.explicit??null});
const sourceSignature=song=>({id:String(song.id),provider:song.source,title:song.title,artist:song.artist,album:song.album,
  duration:song.duration,artists:song.creditedArtistNames,...(song.creditedArtistIDs?{artistIDs:song.creditedArtistIDs}:{}),
  ...(song.creditedArtistMIDs?{artistMIDs:song.creditedArtistMIDs}:{}),isrc:song.isrc??null,explicit:song.explicit??null});
function eligible(song,request) {
  return request?.recordingProvider==='spotify'&&/^[A-Za-z0-9]{22}$/.test(request.recordingItemID??'')
    &&song?.source==='netease'&&positiveID(song.id)&&text(song.title)&&text(request.title)
    &&normalizeRecordingText(song.title)===normalizeRecordingText(request.title)
    &&text(song.album)&&text(request.album)&&normalizedAlbum(song.album)===normalizedAlbum(request.album)
    &&Number.isFinite(song.duration)&&Number.isFinite(request.duration)&&song.duration>0&&Math.abs(song.duration-request.duration)<=0.5
    &&sameRecordingVersions(song,request)&&!(song.isrc&&request.isrc&&song.isrc!==request.isrc)
    &&!(typeof song.explicit==='boolean'&&typeof request.explicit==='boolean'&&song.explicit!==request.explicit)
    &&Array.isArray(song.creditedArtistNames)&&song.creditedArtistNames.length>0&&song.creditedArtistNames.length<=3
    &&song.creditedArtistNames.every(text)&&Array.isArray(request.creditedArtistNames)
    &&request.creditedArtistNames.length===song.creditedArtistNames.length&&request.creditedArtistNames.every(text)
    &&new Set(request.creditedArtistNames.map(normalizeRecordingText)).size===request.creditedArtistNames.length;
}
const latinToken=String.raw`[\p{Script=Latin}\p{M}]+`;
const latinName=String.raw`${latinToken}(?:[ '.’\-]${latinToken})*`;
const hanName=String.raw`[\p{Script=Han}]{2,32}`;
const latinFirst=new RegExp(`^(${latinName})(${hanName})$`,'u');
const hanFirst=new RegExp(`^(${hanName})(${latinName})$`,'u');

function bilingualParts(value) {
  if(!text(value))return null;
  const normalized=value.normalize('NFC'),first=latinFirst.exec(normalized),last=first?null:hanFirst.exec(normalized);
  if(!first&&!last)return null;
  const latin=first?first[1]:last[2],han=first?first[2]:last[1];
  if(sensitive.test(latin)||/\b(?:and|group|duo|trio|feat|featuring|present[sz]?)\b/iu.test(latin)
    ||latin.split(/[ '.’\-]/u).some(token=>[...token].filter(c=>/\p{Script=Latin}/u.test(c)).length<2))return null;
  return {latin:latin.toLowerCase(),han:simplifyRecordingScript(han)};
}

export function hasBilingualArtistRequest(request) {
  return request?.recordingProvider==='spotify'&&typeof request.creditedArtistsComplete==='boolean'
    &&/^[a-f0-9]{64}$/.test(request.spotifyRequestHash??'')
    &&request.creditedArtistNames?.length===1&&request.creditedArtistIDs?.length===1
    &&/^[A-Za-z0-9]{22}$/.test(request.creditedArtistIDs[0])&&!!bilingualParts(request.creditedArtistNames[0]);
}

export function bilingualArtistCandidate(song,request) {
  return hasBilingualArtistRequest(request)&&eligible(song,request)
    &&song.creditedArtistNames.length===1
    &&normalizeRecordingText(song.album)===normalizeRecordingText(request.album)
    &&song.artist===song.creditedArtistNames[0]&&song.creditedArtistNames[0]!==request.creditedArtistNames[0];
}

function bilingualProfileNames(profile,request) {
  const parts=bilingualParts(request.creditedArtistNames[0]),names=[...new Set(profile.names)];
  const latin=names.filter(name=>name.normalize('NFC').toLowerCase()===parts.latin);
  const han=names.filter(name=>new RegExp('^'+hanName+'$','u').test(name)&&simplifyRecordingScript(name)===parts.han);
  return {latin,han};
}

// Multiple distinct raw spellings may attest the same normalized pair. An
// unresolved performer still competes with every other ID on the search page.
export function ambiguousBilingualProfile(profile,request) {
  const {latin,han}=bilingualProfileNames(profile,request);
  return latin.length>0&&han.length>0&&(latin.length>1||han.length>1)
    &&(latin.includes(profile.name)||han.includes(profile.name));
}

export function buildBilingualArtistEvidence(song,request,profile,verifiedPerformerIDs) {
  if(!bilingualArtistCandidate(song,request)||song.creditedArtistIDs?.length!==1||!positiveID(song.creditedArtistIDs[0])
    ||profile?.id!==song.creditedArtistIDs[0]||profile?.name!==song.creditedArtistNames[0]
    ||!Array.isArray(profile.names)||!profile.names.every(text)||profile.names.length>32
    ||!Array.isArray(verifiedPerformerIDs)||verifiedPerformerIDs.length<1||verifiedPerformerIDs.length>3
    ||verifiedPerformerIDs.some(id=>typeof id!=='string'||!positiveID(id))
    ||!same(verifiedPerformerIDs,[...new Set(verifiedPerformerIDs)].sort())
    ||!verifiedPerformerIDs.includes(profile.id))return null;
  const {latin,han}=bilingualProfileNames(profile,request);
  if(latin.length!==1||han.length!==1||![latin[0],han[0]].includes(profile.name))return null;
  return {version:1,policy:BILINGUAL_ARTIST_POLICY,spotifyRequestHash:request.spotifyRequestHash,
    source:sourceSignature(song),request:requestSignature(request),profile:{id:profile.id,name:profile.name,latin:latin[0],han:han[0]},verifiedPerformerIDs};
}

function recoveredBilingualNames(song,request,evidence) {
  const p=evidence.profile;
  if(!p)return null;
  const reconstructed=buildBilingualArtistEvidence(song,request,{id:p.id,name:p.name,names:[p.latin,p.han]},evidence.verifiedPerformerIDs);
  return reconstructed&&same(reconstructed,evidence)?[...request.creditedArtistNames]:null;
}

function assignments(performers,requested) {
  const found=[];
  const visit=(index,used,chosen)=>{
    if(found.length>1)return;
    if(index===performers.length){found.push(chosen);return;}
    const performer=performers[index];
    for(let i=0;i<requested.length;i++)if(!used.has(i)) {
      const rules=performer.names.map(name=>artistAliasRule(name,requested[i])).filter(Boolean);
      const rule=['exact','latin_diacritics','comma_name_order','hyphenated_name_order'].find(value=>rules.includes(value));
      if(rule)visit(index+1,new Set([...used,i]),[...chosen,{...performer,requested:requested[i],rule}]);
    }
  };
  visit(0,new Set(),[]);return found;
}
function validPerformers(performers,song) {
  return Array.isArray(performers)&&performers.length===song.creditedArtistNames.length
    &&new Set(performers.map(p=>p?.id)).size===performers.length
    &&performers.every((p,i)=>p&&positiveID(p.id)&&typeof p.id==='string'&&p.name===song.creditedArtistNames[i]
      &&(song.creditedArtistIDs===undefined||p.id===song.creditedArtistIDs[i])
      &&(song.source!=='qq'||p.mid===song.creditedArtistMIDs?.[i])
      &&Array.isArray(p.names)&&p.names.length>0&&p.names.length<=32&&p.names.every(text)
      &&normalizeRecordingText(p.names[0])===normalizeRecordingText(p.name));
}
export function buildArtistAliasEvidence(song,performers,request,profiles) {
  if(!eligible(song,request)||!Array.isArray(performers))return null;
  const entries=performers.map(p=>({id:String(p.id),name:p.name,names:(profiles.get(String(p.id))??[p.name]).slice(0,32)}));
  if(!validPerformers(entries,song))return null;
  const matches=assignments(entries,request.creditedArtistNames);
  if(matches.length!==1||matches[0].every(p=>p.rule==='exact'))return null;
  return {version:1,policy:ARTIST_ALIAS_RECOVERY_POLICY,source:sourceSignature(song),request:requestSignature(request),performers:matches[0]};
}
// 新曲 and 新歌 both mean new songs in this compilation caption.
// Match the entire trailing label, keeping the rest of the release intact.
function compilationBase(album) {
  if(typeof album!=='string'||!album.includes('新'))return null;
  const text=simplifyRecordingScript(album).trim();
  const match=/(?:\(\s*新[曲歌]\s*\+\s*精选\s*\)|\[\s*新[曲歌]\s*\+\s*精选\s*\]|\s+(?:[-–—]\s+)?新[曲歌]\s*\+\s*精选)$/u.exec(text);
  return match&&text.slice(0,match.index).trim().toLowerCase()||null;
}

// A quoted title followed by a format label is the album's name.
// Parse that title for editions too. Leave every other caption intact.
const comparisonAlbum=album=>album.match(/^「([^「」]+)」\s*(?:數位|数位|数字|數字)?(?:專輯|专辑)$/u)?.[1]||album;
export const hasCompilationCaption=album=>!!compilationBase(comparisonAlbum(album));

// A different release can only be used after comparing its actual sheet.
// Compare the original albums with the same descriptor grammar as a
// QQ ID read. Only compilation and special-edition captions are optional.
function compatibleReleaseAlbums(song,r,comparisonOnly) {
  const playback=comparisonOnly?comparisonAlbum(r.album):r.album;
  const left=editionDetails(song.album,{album:true}),right=editionDetails(playback,{album:true});
  if(!left||!right)return false;
  const versions=parsed=>parsed.descriptors.filter(d=>!['精选','新歌+精选','特别版'].includes(d));
  if(sameDescriptors(versions(left),versions(right))||sameIdentityAlbum(song,r))return true;
  const base=compilationBase(song.album);
  if(base&&base===compilationBase(playback))return true;
  // A concert album may repeat the performer and live marker. Both
  // titles must say live and the complete concert name must remain.
  return /\blive\b/iu.test(song.title)&&/\blive\b/iu.test(r.title)
    &&normalizedAlbum(r.album)===normalizeRecordingText(song.artist)+normalizedAlbum(song.album)+'live';
}
// This private snapshot binds the provider row and the bilingual credit to
// one playback observation. It is never a general-purpose singer alias.
export const COMPARED_RELEASE_POLICY='spotify-compared-release-1';
export function comparedReleaseEvidence(song,r,credit) {
  if(r.creditedArtistsComplete!==false||!positiveID(song.id)||!['qq','netease','kugou'].includes(song.source)
    ||!localizedRecordingMatches(credit,song,r,{compareRelease:true}))return null;
  if(parseRecordingTitle(song.title).guests.length||!compatibleReleaseAlbums(song,r,credit.catalog.kind==='comparison-recording')
    ||song.source==='kugou'&&normalizeRecordingText(song.title)!==normalizeRecordingText(r.title))return null;
  if(song.source==='qq'&&!/^[A-Za-z0-9]{14}$/.test(song.qqMID??''))return null;
  if(song.source!=='kugou') {
    if(!text(song.album)||normalizedAlbum(song.album)===normalizedAlbum(r.album)
      ||song.creditedArtistIDs?.length!==1||!positiveID(song.creditedArtistIDs[0])
      ||song.source==='qq'&&(song.creditedArtistMIDs?.length!==1||!/^\d{3}[A-Za-z0-9]{11}$/.test(song.creditedArtistMIDs[0])))return null;
    if(artistLinks.some(other=>other.spotifyID!==credit.catalog.spotifyID
      &&(other[song.source+'ID']===song.creditedArtistIDs[0]||song.source==='qq'&&other.qqMID===song.creditedArtistMIDs[0])))return null;
  }
  // The ordinary title parser still checks guests, works and soundtrack
  // medium. It may equate a descriptive soundtrack credit and a bare title.
  if(recordingScore({...song,artistAliasEvidence:undefined,creditedArtistNames:r.creditedArtistNames},r)<0)return null;
  const source=sourceSignature(song),other=credit.catalog.kind==='comparison-recording';
  const differentAlbum=other&&normalizedAlbum(song.album)!==normalizedAlbum(credit.catalog.native.album);
  if(other&&song.source==='qq'&&(differentAlbum||normalizeRecordingText(song.title)!==normalizeRecordingText(r.title))
    &&song.subtitle)source.subtitle=song.subtitle;
  return {version:1,policy:COMPARED_RELEASE_POLICY,source,request:requestSignature(r),
    ...(differentAlbum?{requireExactWords:true}:{}),
    ...(song.source==='qq'?{songMID:song.qqMID}:{}),
    catalog:credit.catalog,fingerprint:credit.fingerprint};
}
export function recoveredArtistNames(song,request) {
  try {
    const e=song.artistAliasEvidence;
    if(e?.policy===COMPARED_RELEASE_POLICY)return same(e,comparedReleaseEvidence(song,request,e))?[...request.creditedArtistNames]:null;
    if(e?.policy===SPOTIFY_ARTIST_LINK_POLICY) {
      const link=spotifyArtistLink(request)??sourceLink(e,song,request);
      if(!same(e,linkedEvidence(song,request,link)))return null;
      return [...request.creditedArtistNames,...(link.catalog?.duet?[link.catalog.duet.guest]:[])];
    }
    if(e?.policy===BILINGUAL_ARTIST_POLICY)return recoveredBilingualNames(song,request,e);
    if(e?.policy===ARTIST_DISCOVERY_CAPABILITY)return recoveredDiscoveryNames(song,request);
    if(e?.policy===SPOTIFY_REVIEWED_SOURCE_CAPABILITY)return recoveredReviewedSpotifyNames(song,request);
    if(e?.policy===ARTIST_ID_ALIAS_POLICY&&song.source==='netease'||e?.policy===QQ_ARTIST_ID_ALIAS_POLICY&&song.source==='qq')return recoveredIdentityNames(song,request);
    if(!eligible(song,request)||e?.version!==1||e.policy!==ARTIST_ALIAS_RECOVERY_POLICY
      ||!same(e.source,sourceSignature(song))||!same(e.request,requestSignature(request))||!validPerformers(e.performers,song))return null;
    const matches=assignments(e.performers,request.creditedArtistNames);
    return matches.length===1&&matches[0].some(p=>p.rule!=='exact')&&same(matches[0],e.performers)
      ?matches[0].map(p=>p.requested):null;
  }catch{return null;}
}

const incompleteCredit=(song,request)=>request?.creditedArtistsComplete===false&&song?.source==='qq';
// QQ sometimes files a self-titled single on the soundtrack. When the request
// names no work, require the QQ subtitle and album to name the same work and
// medium. This path still needs an independent Spotify-ID to QQ-MID link.
export function qqIdentityRelease(song,request) {
  if(sameIdentityAlbum(song,request)||localizedRecordingMatches(request.localizedCredit,song,request)||qqThemeRelease(song,request))return true;
  if(request.creditedArtistIDs?.length===1&&song.creditedArtistNames?.length===1
    &&song.duration===Math.floor(request.duration)&&normalizeRecordingText(song.title)===normalizeRecordingText(request.title)
    &&bilingualRelease(song.album,request.album))return true;
  if(!incompleteCredit(song,request)||request.creditedArtistIDs?.length!==1||song.creditedArtistNames?.length!==1
    ||!text(song.subtitle)||!text(song.album)||!text(song.title)||!text(request.title)||!text(request.album)
    ||!Number.isInteger(song.duration)||song.duration!==Math.floor(request.duration))return false;
  const label=value=>simplifyRecordingScript(value.normalize('NFKC')).trim();
  const title=label(request.title);
  if(!/^[\p{L}\p{M}\p{N} ]+$/u.test(title)||label(request.album)!==title||label(song.title)!==title)return false;
  const role=label(song.subtitle).match(/^《([^《》]+)》(电视剧|电影)(?:插曲|(?:片[头尾])?主题曲|片[头尾]曲)$/u);
  if(!role||!role[1].trim())return false;
  const release=label(song.album);
  if(!release.startsWith(role[1]))return false;
  const suffix=release.slice(role[1].length).trimStart();
  return suffix===role[2]+'原声带'||suffix===role[2]+'剧情原声带';
}
// Whether a row could carry identity evidence at all, before any identity is read.
export function identityEligible(song,request) {
  return request?.recordingProvider==='spotify'&&/^[A-Za-z0-9]{22}$/.test(request.recordingItemID??'')
    &&['netease','qq'].includes(song?.source)&&positiveID(song.id)&&text(song.album)&&text(request.album)
    // Album translations are considered only with ID evidence and tight clocks.
    &&(song.source==='qq'?qqIdentityRelease(song,request):normalizedAlbum(song.album)===normalizedAlbum(request.album)
      ||song.creditedArtistNames?.length===1&&Math.abs(song.duration-request.duration)<=.5
        &&normalizeRecordingText(song.title)===normalizeRecordingText(request.title)&&bilingualRelease(song.album,request.album))
    &&Array.isArray(request.creditedArtistNames)&&request.creditedArtistNames.length>0&&request.creditedArtistNames.length<=3
    &&request.creditedArtistNames.every(text)&&new Set(request.creditedArtistNames.map(normalizeRecordingText)).size===request.creditedArtistNames.length
    &&Array.isArray(request.creditedArtistIDs)&&request.creditedArtistIDs.length===request.creditedArtistNames.length
    &&request.creditedArtistIDs.every(v=>typeof v==='string'&&/^[A-Za-z0-9]{22}$/.test(v))
    &&new Set(request.creditedArtistIDs).size===request.creditedArtistIDs.length
    // A complete credit maps every performer. An incomplete App Remote credit
    // names some of a QQ source's performers, as its ordinary admission allows
    // (at most three).
    &&Array.isArray(song.creditedArtistNames)&&(incompleteCredit(song,request)
      ?song.creditedArtistNames.length>=request.creditedArtistNames.length&&song.creditedArtistNames.length<=3
      :song.creditedArtistNames.length===request.creditedArtistNames.length)
    &&Array.isArray(song.creditedArtistIDs)&&song.creditedArtistIDs.length===song.creditedArtistNames.length
    &&song.creditedArtistIDs.every(v=>typeof v==='string'&&positiveID(v))&&new Set(song.creditedArtistIDs).size===song.creditedArtistIDs.length
    &&(song.source!=='qq'||Array.isArray(song.creditedArtistMIDs)&&song.creditedArtistMIDs.length===song.creditedArtistNames.length
      &&song.creditedArtistMIDs.every(value=>typeof value==='string'&&/^\d{3}[A-Za-z0-9]{11}$/.test(value))
      &&new Set(song.creditedArtistMIDs).size===song.creditedArtistMIDs.length)
    // Identity evidence changes names only. All ordinary recording gates still
    // run, including the existing duration policy used by provider aliases.
    &&recordingScore({...song,artistAliasEvidence:undefined,creditedArtistNames:request.creditedArtistNames},request)>=0;
}
function identitySupports(identity,performer,requested,requestedID,provider,solo) {
  if(!(validArtistIdentity(identity)||validDiscoveryIdentity(identity))||identity.spotifyArtistID!==requestedID)return false;
  const names=new Set(identity.names.map(normalizeRecordingText));
  const credit=normalizeRecordingText(requested);
  if(!names.has(credit))return false;
  if(provider==='qq') {
    if(!(identity.version===2||identity.authority==='musicbrainz')||!identity.qqSingerMIDs.includes(performer.mid))return false;
    if(names.has(normalizeRecordingText(performer.name)))return true;
    // A solo listing may concatenate two catalog labels. Neither a substring
    // nor a transliteration is evidence for the other half of the name.
    const parts=solo&&bilingualParts(performer.name);
    if(!parts)return false;
    const labels=[parts.han,parts.latin].map(normalizeRecordingText);
    return labels.includes(credit)&&labels.every(label=>names.has(label));
  }
  if(!names.has(normalizeRecordingText(performer.name)))return false;
  if(identity.neteaseArtistIDs.length)return identity.neteaseArtistIDs.includes(performer.id);
  // Some entities lack a NetEase ID. Require two distinct fresh provider
  // profile names, including its canonical name; a shared homonym is insufficient.
  return new Set(performer.names.filter(name=>names.has(normalizeRecordingText(name))).map(normalizeRecordingText)).size>=2;
}
function identityAssignments(performers,request,identities,provider) {
  const found=[],incomplete=request.creditedArtistsComplete===false&&provider==='qq';
  const visit=(at,used,chosen)=>{
    if(found.length>1)return;
    // Every requested name is assigned exactly once.
    if(at===performers.length){if(used.size===request.creditedArtistNames.length)found.push(chosen);return;}
    const p=performers[at];
    for(let i=0;i<request.creditedArtistNames.length;i++)if(!used.has(i)) {
      const requested=request.creditedArtistNames[i],requestedID=request.creditedArtistIDs[i];
      if(p.names.some(name=>normalizeRecordingText(name)===normalizeRecordingText(requested)))
        visit(at+1,new Set([...used,i]),[...chosen,{...p,requested,requestedID,rule:'exact'}]);
      else {
        const matched=identities.filter(identity=>identitySupports(identity,p,requested,requestedID,provider,performers.length===1));
        if(matched.length===1)visit(at+1,new Set([...used,i]),[...chosen,{...p,requested,requestedID,rule:'catalog_artist_identity',identity:matched[0]}]);
      }
    }
    // An incomplete credit leaves the other performers as the source credits
    // them; a second way to assign the requested name makes it ambiguous.
    if(incomplete)visit(at+1,used,[...chosen,{...p,requested:p.name,rule:'additional'}]);
  };
  visit(0,new Set(),[]);return found;
}
// Bind the fresh subtitle when release admission depended on it, and always
// for a self-titled single that QQ files on its work's soundtrack: the
// localized credit admits that row only through the subtitle. Proofs stored
// before this rule omit it and are rebuilt on the next lookup.
function identitySource(song,request) {
  const source=sourceSignature(song);
  if(song.source==='qq'&&(!sameIdentityAlbum(song,request)||qqSoundtrackOfSingle(song,request)))source.subtitle=song.subtitle;
  return source;
}
// An artist link supplies only a missing provider ID. It is never an
// alias by text, a track selection, or permission to change a release.
const require=createRequire(import.meta.url);
const artistLinks=require('../data/spotify-artist-links.json').map(Object.freeze);
export function spotifyArtistLink(request) {
  if(request?.recordingProvider!=='spotify'||!text(request.album)||request.creditedArtistIDs?.length!==1
    ||request.creditedArtistNames?.length!==1)return null;
  return artistLinks.find(link=>request.creditedArtistIDs[0]===link.spotifyID
    &&request.creditedArtistNames[0]===link.spotifyName)??null;
}
// A localized catalog row attests only to this song's credit. Keep the
// provider's own numeric ID and MID in the source signature on every read.
function sourceLink(v,song,request) {
  if(!localizedRecordingMatches(v,song,request))return verifiedCatalogLink(v,request,song.source);
  return {spotifyID:v.catalog.spotifyID,nativeName:song.artist,[song.source+'ID']:song.creditedArtistIDs[0],
    ...(song.source==='qq'?{qqMID:song.creditedArtistMIDs[0]}:{}),catalog:v.catalog,fingerprint:v.fingerprint};
}
function linkedEvidence(song,request,link) {
  if(!link)return null;
  const localized=link.catalog?.kind==='localized-recording';
  if(!identityEligible(song,localized?{...request,localizedCredit:link}:request))return null;
  if(link.catalog?.providers?.[song.source].votes.some(v=>v.providerID===String(song.id)))return null;
  const duet=link.catalog?.duet;
  if(duet&&!same(catalogDuet(song,request),duet))return null;
  const names=duet?[link.nativeName,duet.guest]:[link.nativeName];
  const soundtrack=link.catalog?.anchor&&!duet&&tightClock(song,request)
    &&normalizeRecordingText(link.catalog.anchor.artist)===normalizeRecordingText(request.artist)
    &&(bareSoundtrackMatch(song,request)||qqThemeRelease(song,request));
  if(song.artist!==names.join(' & ')||!same(song.creditedArtistNames,names)
    ||!same(song.creditedArtistIDs,[link[song.source+'ID'],...(duet?[duet.guestID]:[])]))return null;
  if(!localized&&!soundtrack&&(!normalizedAlbum(song.album)||normalizedAlbum(song.album)!==normalizedAlbum(request.album)&&!bilingualRelease(song.album,request.album)
    ||!normalizeRecordingText(song.title)||normalizeRecordingText(song.title)!==normalizeRecordingText(request.title)
      &&!(tightClock(song,request)&&alternateTitleSpelling(song.title,request.title))))return null;
  if(song.source==='qq'&&!same(song.creditedArtistMIDs,[link.qqMID,...(duet?[duet.guestMID]:[])]))return null;
  // Only the catalog continuation compares the complete words and their
  // starts against a previously admitted sheet before allowing a wider gap.
  if(!tightClock(song,request)&&(link.catalog?.compareClock!==true||normalizedAlbum(song.album)!==normalizedAlbum(request.album)
    ||normalizeRecordingText(link.catalog.anchor.artist)!==normalizeRecordingText(request.artist)))return null;
  const source=localized||soundtrack?identitySource(song,request):sourceSignature(song);
  if(localized&&link.catalog.afterMiss&&song.source==='qq') {
    if(!/^\d{3}[A-Za-z0-9]{11}$/.test(song.qqMID))return null;
    source.subtitle=song.subtitle;
  }
  return {version:1,policy:SPOTIFY_ARTIST_LINK_POLICY,source,
    ...(localized&&link.catalog.afterMiss&&song.source==='qq'?{songMID:song.qqMID}:{}),
    ...(link.catalog?{catalog:link.catalog,fingerprint:link.fingerprint}:{}),
    request:{...requestSignature(request),complete:request.creditedArtistsComplete}};
}
export function buildArtistIdentityEvidence(song,performers,request,profiles,identities) {
  if(!identityEligible(song,request)||!Array.isArray(performers)||!Array.isArray(identities)||identities.length>4)return null;
  const entries=performers.map(p=>({id:String(p.id),...(song.source==='qq'?{mid:p.mid}:{}),name:p.name,names:(profiles.get(String(p.id))??[p.name]).slice(0,32)}));
  if(!validPerformers(entries,song))return null;
  const link=spotifyArtistLink(request)??identities.map(v=>sourceLink(v,song,request)).find(Boolean);
  const linked=link&&identities.some(v=>same(v,link)||link.catalog?.kind==='localized-recording'&&v.fingerprint===link.fingerprint);
  if(linked&&link.catalog&&artistLinks.some(other=>other.spotifyID!==link.spotifyID
      &&(other[song.source+'ID']===link[song.source+'ID']||song.source==='qq'&&other.qqMID===link.qqMID)))return null;
  if(identities.length>3&&!linked)return null;
  if(linked) {
    // A positive external claim takes precedence, including a conflict.
    const claims=identities.filter(v=>v?.spotifyArtistID===link.spotifyID)
      .flatMap(v=>(song.source==='qq'?v.qqSingerMIDs:v.neteaseArtistIDs)??[]);
    if(!claims.length)return linkedEvidence(song,request,link);
  }
  const matches=identityAssignments(entries,request,identities,song.source);
  if(matches.length!==1||!matches[0].some(p=>p.rule==='catalog_artist_identity'))return null;
  return {version:1,policy:song.source==='qq'?QQ_ARTIST_ID_ALIAS_POLICY:ARTIST_ID_ALIAS_POLICY,source:identitySource(song,request),request:requestSignature(request),performers:matches[0]};
}
function recoveredIdentityNames(song,request) {
  const e=song.artistAliasEvidence;
  if(!identityEligible(song,request)||e?.version!==1||!same(e.source,identitySource(song,request))||!same(e.request,requestSignature(request))
    ||!validPerformers(e.performers,song))return null;
  const identities=e.performers.flatMap(p=>p.identity?[p.identity]:[]);
  const base=e.performers.map(({requested,requestedID,rule,identity,...p})=>p);
  const matches=identityAssignments(base,request,identities,song.source);
  return matches.length===1&&matches[0].some(p=>p.rule==='catalog_artist_identity')&&same(matches[0],e.performers)?matches[0].map(p=>p.requested):null;
}

// Broadening discovery never authorizes acceptance. Reuse the second NetEase
// query only when the first page has no plausible metadata anchor, keeping the
// existing two-query bound and retaining short-title / Apple behavior. An
// incomplete App Remote credit's ID can admit a NetEase row search already
// found (resolveArtistAliases), but it does not widen NetEase's search.
export function recoverySearchTitle(request) {
  const title=request?.title;
  if(request?.recordingProvider==='spotify'&&request.creditedArtistsComplete!==false&&text(title)&&text(request.album)&&Number.isFinite(request.duration)
    &&Array.isArray(request.creditedArtistIDs)&&request.creditedArtistIDs.length>0&&request.creditedArtistIDs.length<=3
    &&request.creditedArtistIDs.length===request.creditedArtistNames?.length
    &&request.creditedArtistIDs.every(v=>typeof v==='string'&&/^[A-Za-z0-9]{22}$/.test(v)))return title;
  return request?.recordingProvider==='spotify'&&text(request.album)&&Number.isFinite(request.duration)
    &&typeof title==='string'&&/^[\p{Script=Han}\p{P}\p{Z}\s]+$/u.test(title)
    &&(title.match(/\p{Script=Han}/gu)?.length??0)>=3&&Array.isArray(request.creditedArtistNames)
    &&request.creditedArtistNames.some(name=>/\p{Script=Latin}/u.test(name))?title:null;
}
