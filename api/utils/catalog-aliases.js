import {catalogVersionLanguage} from './catalog-version-language.js';
import {createRequire} from 'node:module';
import {fetchJSON,withDeadline} from './fetch-json.js';
import {recordingScore,recordingNames,sameRecordingNames,normalizeRecordingText,normalizedAlbum,stripThemeDescriptionSuffix} from './recording-match.js';
import {configuredAppleCatalog,sameCatalogRecording,CATALOG_RESOLUTION_VERSION} from './apple-catalog.js';
const require=createRequire(import.meta.url);
const {recordings:reviewedAliases}=require('../data/reviewed-catalog-aliases.json');
const {recordings:reviewedLanguages}=require('../data/reviewed-catalog-languages.json');
const matchesCatalogDuration=(request,song)=>request.catalog_id===song.catalog_id&&Number.isFinite(request.duration)&&request.duration>0
 &&Number.isFinite(song.duration)&&song.duration>0&&(Math.abs(request.duration-song.duration)<=0.5
  ||Number.isInteger(request.duration)&&Math.floor(song.duration)===request.duration);
function recordingVersionLanguage(request,songs) {
 if(!request.catalog_id)return undefined;
 const storefront=request.storefront??'us';
 const rows=songs.filter(song=>song.storefront===storefront&&matchesCatalogDuration(request,song));
 const titleLanguage=catalogVersionLanguage(rows.map(song=>song.title));
 const reviewed=reviewedLanguages.find(entry=>entry.catalog_id===request.catalog_id&&entry.storefronts.includes(storefront)
  &&rows.some(song=>matchesCatalogDuration(entry,song)));
 if(!reviewed)return titleLanguage;
 if(titleLanguage)return titleLanguage===reviewed.language?titleLanguage:'conflict';
 if(rows.some(song=>matchesCatalogDuration(reviewed,song)&&normalizeRecordingText(reviewed.title)===normalizeRecordingText(song.title)))return reviewed.language;
 return undefined;
}
const signature=(a,b)=>matchesCatalogDuration(a,b)
 &&['title','artist','album'].every(key=>typeof a[key]==='string'&&typeof b[key]==='string'&&normalizeRecordingText(a[key])===normalizeRecordingText(b[key]));
const valid=song=>typeof song.title==='string'&&typeof song.artist==='string'&&Number.isFinite(song.duration);
const item=(song,storefront)=>({catalog_id:String(song.trackId),title:song.trackName,artist:song.artistName,album:song.collectionName,duration:song.trackTimeMillis/1000,
 storefront,genres:song.primaryGenreName?[song.primaryGenreName]:[],provenance:'itunes',
 ...(['explicit','notExplicit','cleaned'].includes(song.trackExplicitness)?{explicit:song.trackExplicitness==='explicit'}:{})});
// Seven territories, three simultaneous reads, one caller-owned deadline. This
// registry covers native and international names without scanning every market.
export const CATALOG_TERRITORIES=['us','hk','tw','cn','jp','kr'];
async function mapBounded(values,work,{deadline,signal}={}) {
 const results=values.map(()=>[]);let next=0;
 if(deadline<=Date.now())return results;
 try{await withDeadline(async child=>{
  await Promise.all(Array.from({length:Math.min(3,values.length)},async()=>{
   while(next<values.length&&!child.aborted){const index=next++;const value=await work(values[index],child);if(!child.aborted)results[index]=value;}
  }));
 },Math.max(1,deadline-Date.now()),signal);}catch{}
 return results;
}
const key=song=>JSON.stringify([normalizeRecordingText(song.artist),normalizeRecordingText(song.title),normalizedAlbum(song.album??'')]);
export const matchesLiteralCatalogTarget=(target,request,catalogID=request.catalog_id)=>
 target.catalog_id===catalogID&&target.artist===request.artist&&target.title===request.title&&(target.album??null)===(request.album??null);
const searchFields=(song,explicit)=>({catalog_id:song.catalog_id,title:song.title,artist:song.artist,album:song.album,duration:song.duration,
 ...(typeof explicit==='boolean'?{explicit}:{}),
 ...(song.artist_entities?.length?{artist_entities:song.artist_entities}:{})});
function finish(request,songs,catalogID,method,reviewedSearches=[]) {
 const priority=s=>{const index=CATALOG_TERRITORIES.indexOf(s.storefront);return index<0?99:index;};
 const ordered=[...songs].sort((a,b)=>priority(a)-priority(b)||key(a).localeCompare(key(b),'en'));
 // A catalog item supplies edition evidence; the caller cannot assert it.
 // Conflicting known territory ratings grant no explicit-sheet permission.
 const ratings=[...new Set(ordered.map(s=>typeof s.explicit==='boolean'?s.explicit:s.content_rating==='explicit'?true:s.content_rating==='clean'?false:null).filter(v=>v!==null))];
 const explicit=ratings.length===1?ratings[0]:undefined;
 const entities=[...new Map(ordered.flatMap(s=>s.artist_entities??[]).map(s=>[s.id+':'+s.name,s])).values()].slice(0,48);
 const expected=recordingNames(request,entities),artists=ordered.filter(s=>recordingNames(s,entities).credits.length===expected.credits.length);
 const complete=ordered.filter(s=>recordingNames(s,entities).credits.length===expected.credits.length);
 // Mixed MusicKit labels (native title, international artist) may not occur as
 // a complete catalog localization. Try the verified title's complete locale
 // first so a slow international query cannot consume the recovery deadline.
 // Keep canonical queries and the same bounded set of trusted candidates.
 const localized=!ordered.some(s=>sameRecordingNames(s,request))
  ? complete.find(s=>recordingNames(s,entities).title===expected.title):null;
 const lyricAvailability=[...new Set(ordered.filter(s=>s.catalog_id===catalogID&&s.provenance==='apple_music')
  .map(s=>s.has_lyrics).filter(value=>typeof value==='boolean'))];
 const catalogHasLyrics=lyricAvailability.length===1?lyricAvailability[0]:lyricAvailability.length===2?null:undefined;
 // Preserve the verified literal spelling before normalization deduplicates
 // album suffixes. It must remain in range of the provider search limit.
 const literal=catalogHasLyrics===false||catalogHasLyrics===null
  ? complete.find(s=>matchesLiteralCatalogTarget(s,request,catalogID)):null;
 const candidates=[...(literal?[literal]:[]),...(localized?[localized]:[]),...reviewedSearches,...complete,...complete.flatMap(s=>artists.map(a=>({...s,artist:a.artist})))];
 const seen=new Set(),searches=candidates.filter(s=>{const k=key(s);if(seen.has(k))return false;seen.add(k);return true;}).map(s=>searchFields(s,explicit)).slice(0,8);
 const canonical=ordered.find(s=>s.storefront==='us')??ordered[0];
 const aliases=searches.filter(song=>key(song)!==key(request));
 const versionLanguage=recordingVersionLanguage(request,ordered);
 const resolution={...(versionLanguage?{version_language:versionLanguage}:{}),version:CATALOG_RESOLUTION_VERSION,method,requested:{catalog_id:request.catalog_id??null,storefront:request.storefront??null},
  canonical_recording_id:'apple:'+ordered.map(s=>s.catalog_id).sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0)[0],canonical_context:{title:canonical.title,artist:canonical.artist},
  accepted_request:{catalog_id:request.catalog_id??catalogID,artist:request.artist,title:request.title,album:request.album??null,duration:request.duration},
  catalog_items:[...new Map(ordered.map(s=>[s.storefront+':'+s.catalog_id,{catalog_id:s.catalog_id,storefront:s.storefront,provenance:s.provenance}])).values()],
  isrc:ordered.find(s=>s.isrc)?.isrc??null,...(catalogHasLyrics!==undefined?{catalog_has_lyrics:catalogHasLyrics}:{}),
  ...(typeof explicit==='boolean'?{explicit}:{}),...(entities.length?{artist_entities:entities}:{}),genres:[...new Set(ordered.flatMap(s=>s.genres??[]))],searches};
 Object.defineProperties(aliases,{
  resolution:{value:resolution},
  // Fresh provider rows, for policies that need a single complete Apple anchor.
  catalogItems:{value:ordered},
 });
 return aliases;
}
export async function resolveCatalogAliases(request,context={}) {
 if(!Number.isFinite(request.duration))return [];
 if(process.env.LYRICA_CATALOG_RESOLUTION_ENABLED==='0')return [];
 const appleCatalog=context.appleCatalog===undefined?configuredAppleCatalog():context.appleCatalog;
 const deadline=Date.now()+Math.min(context.catalogBudgetMs??2300,2300),budget={deadline,signal:context.signal};
 let catalogID=request.catalog_id,discovered=[];
 if(catalogID!=null&&!/^\d{1,20}$/.test(catalogID))return [];
 const countries=[...new Set([request.storefront??'us','us','hk',...CATALOG_TERRITORIES,request.account_storefront??'us'])].slice(0,8);
 const lookupRequest=request.album?{...request,title:stripThemeDescriptionSuffix(request.title)}:request;
 if(!catalogID){
  if(!request.album)return [];
  const pages=await mapBounded([...new Set([request.storefront??'us','tw'])],async(country,signal)=>{
   try{const params=new URLSearchParams({term:`${lookupRequest.artist} ${lookupRequest.title}`,country,entity:'song',limit:'15'});
    return ((await fetchJSON(`https://itunes.apple.com/search?${params}`,{...context,signal})).results??[]).filter(s=>s.kind==='song').map(s=>item(s,country)).filter(valid);
   }catch{return [];}
  },budget);
  const candidates=pages.flat().filter(s=>/^\d{1,20}$/.test(s.catalog_id)&&recordingScore(s,lookupRequest)>=0&&Math.abs(s.duration-request.duration)<=0.5&&s.album&&normalizedAlbum(s.album)===normalizedAlbum(request.album));
  const ids=[...new Set(candidates.map(s=>s.catalog_id))];if(ids.length!==1)return [];
  catalogID=ids[0];discovered=pages.flat().filter(s=>s.catalog_id===catalogID);
 }
 const results=await mapBounded(countries,async(country,signal)=>{
  if(signal.aborted)return [];
  if(appleCatalog){try{const songs=await withDeadline(child=>appleCatalog.lookup(catalogID,country,{...context,signal:child}),Math.min(800,Math.max(1,deadline-Date.now())),signal);if(songs.some(song=>matchesCatalogDuration({...request,catalog_id:catalogID},song)))return songs;}catch{}}
  try{
   const lang={tw:'zh_tw',cn:'zh_cn'}[country];
   const params=new URLSearchParams({id:catalogID,country,...(lang?{lang}:{})});
   return ((await fetchJSON(`https://itunes.apple.com/lookup?${params}`,{...context,signal})).results??[])
    .filter(s=>s.kind==='song'&&String(s.trackId)===catalogID).map(s=>item(s,country)).filter(valid);
  }catch{return [];}
 },budget);
 let songs=[...discovered,...results.flat()].filter(s=>matchesCatalogDuration({...request,catalog_id:catalogID},s));
 const entities=songs.flatMap(s=>s.artist_entities??[]);
 const expected=recordingNames(lookupRequest,entities);
 const titleMatches=songs.filter(s=>recordingNames(s).title===expected.title);
 const artists=songs.filter(s=>JSON.stringify(recordingNames(s,entities).credits)===JSON.stringify(expected.credits));
 if(!titleMatches.length||!artists.length){
  const review=reviewedAliases.find(entry=>entry.acceptedRequests.some(s=>signature(request,s)));
  const anchors=review?songs.filter(song=>review.anchors.some(anchor=>signature(song,anchor))):[];
  return anchors.length?finish(request,anchors,catalogID,'reviewed_alias'):[];
 }
 if(!titleMatches.some(s=>recordingScore({...s,artist:request.artist,title:request.title},{...request,artist_entities:entities})>=0))return [];
 if(request.album&&!songs.some(s=>s.album&&normalizedAlbum(s.album)===normalizedAlbum(request.album)))return [];
 const anchor=songs.find(s=>s.isrc&&s.artist_ids?.length);
 if(request.isrc&&anchor?.isrc&&request.isrc!==anchor.isrc)return [];
 if(appleCatalog&&anchor&&!context.signal?.aborted&&process.env.LYRICA_CATALOG_EQUIVALENTS_ENABLED!=='0'){
  const missing=countries.filter(country=>!songs.some(s=>s.storefront===country));
  const equivalents=await mapBounded(missing.slice(0,3),async(country,signal)=>{
   try{
    let items=await appleCatalog.equivalents(catalogID,country,{...context,signal});
    if(!items.length)items=await appleCatalog.byISRC(anchor.isrc,country,{...context,signal});
    const verified=items.filter(s=>sameCatalogRecording(anchor,s));
    return new Set(verified.map(s=>s.catalog_id)).size===1?verified:[];
   }catch{return [];}
  },budget);songs=[...songs,...equivalents.flat()];
 }
 const review=reviewedAliases.find(entry=>entry.acceptedRequests.some(song=>signature(request,song))
  &&entry.anchors.some(anchor=>songs.some(song=>signature(song,anchor))));
 const reviewedSearches=(review?.searchAliases??[]).filter(song=>matchesCatalogDuration({...request,catalog_id:catalogID},song));
 return finish(request,songs,catalogID,reviewedSearches.length?'reviewed_alias':songs.some(s=>s.catalog_id!==catalogID)?'catalog_equivalent':'same_catalog_id',reviewedSearches);
}
