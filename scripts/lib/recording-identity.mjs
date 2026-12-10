// Turns an owner's song link into the exact request the app sends.
// Uses only public catalog pages, plus the Apple Music API when MusicKit
// credentials are configured. Never writes anywhere.
import {createDeveloperToken} from '../../api/utils/apple-catalog.js';

const SPOTIFY_ID=/^[A-Za-z0-9]{22}$/;
const UA='Mozilla/5.0 (compatible; LyricaDiagnosis/1.0)';

export function parseSongInput(input,{service,storefront}={}) {
 const text=String(input??'').trim();
 if(!text)return null;
 let match=/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([A-Za-z0-9]{22})/i.exec(text)??/^spotify:track:([A-Za-z0-9]{22})$/.exec(text);
 if(match)return {service:'spotify',itemID:match[1]};
 if(/music\.apple\.com\//i.test(text)) {
  const address=new URL(text),parts=address.pathname.split('/').filter(Boolean);
  const id=address.searchParams.get('i')??(parts[1]==='song'?parts.at(-1):null);
  if(!/^\d{1,20}$/.test(id??''))throw new Error('Apple Music link has no song ID (an album link needs ?i=<song>)');
  return {service:'apple',catalogID:id,storefront:storefront??(/^[a-z]{2}$/.test(parts[0])?parts[0]:'us')};
 }
 match=/^apple:(\d{1,20})$/.exec(text);
 if(match)return {service:'apple',catalogID:match[1],storefront:storefront??'us'};
 if(/^\d{1,20}$/.test(text)&&service!=='spotify')return {service:'apple',catalogID:text,storefront:storefront??'us'};
 if(SPOTIFY_ID.test(text)&&service!=='apple')return {service:'spotify',itemID:text};
 throw new Error(`unrecognized song input: ${text}`);
}

async function getText(url,{headers={},timeoutMs=15000}={}) {
 const response=await fetch(url,{headers:{'User-Agent':UA,...headers},signal:AbortSignal.timeout(timeoutMs),redirect:'follow'});
 if(!response.ok)throw Object.assign(new Error(`HTTP ${response.status} from ${new URL(url).host}`),{status:response.status});
 return response.text();
}
const decodeEntities=text=>text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|#39);/gi,(_,code)=>{
 const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
 if(named[code.toLowerCase()])return named[code.toLowerCase()];
 const n=code[1]==='x'||code[1]==='X'?parseInt(code.slice(2),16):Number(code.slice(1));
 return Number.isFinite(n)?String.fromCodePoint(n):_;
});
const meta=(html,name)=>{
 const match=new RegExp(`<meta[^>]+(?:property|name)="${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}"[^>]*content="([^"]*)"`,'i').exec(html);
 return match?decodeEntities(match[1]):null;
};

// Spotify's public embed carries the exact item, artists with IDs, duration and
// explicit flag; the track page names the album. ISRC is not public there.
const EMBED_ARTIST_CAP=10;
export async function spotifyRecording(itemID,{observation='web_api',isrc=null,market=null}={}) {
 const embed=await getText(`https://open.spotify.com/embed/track/${itemID}`);
 const data=/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s.exec(embed);
 const entity=data&&JSON.parse(data[1])?.props?.pageProps?.state?.data?.entity;
 if(!entity||entity.id!==itemID)throw new Error('Spotify embed did not describe this track');
 const page=await getText(`https://open.spotify.com/track/${itemID}`,{headers:{'User-Agent':'facebookexternalhit/1.1'}});
 const albumURL=meta(page,'music:album');
 // "Artist, Artist · Album · Song · Year"
 const parts=(meta(page,'og:description')??'').split(' · ');
 let album=parts.length>=4&&parts.at(-2)==='Song'?parts.slice(1,-2).join(' · '):null;
 if(!album&&albumURL)try{album=meta(await getText(albumURL,{headers:{'User-Agent':'facebookexternalhit/1.1'}}),'og:title')?.replace(/^Listen to (.*) - Album by .*$/s,'$1')??null;}catch{}
 const artists=entity.artists.map(a=>a.name),artistIDs=entity.artists.map(a=>a.uri.split(':').at(-1));
 const metadata=observation==='app_remote'
  ?{origin:'spotify',observation,artists_complete:false,title:entity.name,artists:[artists[0]],artist_ids:[artistIDs[0]],...(album?{album}:{}),duration_ms:entity.duration}
  :{origin:'spotify',observation:'web_api',artists_complete:true,title:entity.name,artists,artist_ids:artistIDs,...(album?{album}:{}),duration_ms:entity.duration,
   ...(isrc?{isrc}:{}),explicit:entity.isExplicit===true};
 return {recording:{version:3,provider:'spotify',item_id:itemID,...(market?{market}:{}),metadata},
  evidence:{source:'open.spotify.com embed and track page',playable:entity.isPlayable===true,playability:entity.playabilityReason??null,
   releaseDate:entity.releaseDate?.isoString?.slice(0,10)??null,albumURL,isrcKnown:Boolean(isrc),
   // The embed lists at most ten artists; the app's Web API observation lists them all.
   ...(observation!=='app_remote'&&artists.length>=EMBED_ARTIST_CAP?{warning:`Spotify's public pages list at most ${EMBED_ARTIST_CAP} artists and this track has at least that many, so this web_api request may be missing artists the app sends. Use the app's stored request or --request FILE.`}:{})}};
}

function appleCredentials(env) {
 const teamID=env.APPLE_MUSIC_TEAM_ID,keyID=env.APPLE_MUSIC_KEY_ID,privateKey=env.APPLE_MUSIC_PRIVATE_KEY;
 return teamID&&keyID&&privateKey?{teamID,keyID,privateKey}:null;
}
// The app sends MusicKit's own catalog attributes. The Apple Music API is that
// source; the public iTunes lookup is the fallback without credentials.
export async function appleRecording(catalogID,storefront,{accountStorefront=storefront,includeISRC=true,env=process.env}={}) {
 const credentials=appleCredentials(env);
 if(credentials) {
  const token=createDeveloperToken(credentials);
  const body=JSON.parse(await getText(`https://api.music.apple.com/v1/catalog/${storefront}/songs/${catalogID}`,{headers:{Authorization:'Bearer '+token}}));
  const a=body.data?.[0]?.attributes;
  if(!a)throw new Error(`Apple Music has no song ${catalogID} in storefront ${storefront}`);
  return {recording:{catalog_id:catalogID,artist:a.artistName,title:a.name,album:a.albumName??null,duration:a.durationInMillis/1000,storefront,
   ...(accountStorefront?{account_storefront:accountStorefront}:{}),...(includeISRC&&a.isrc?{isrc:a.isrc}:{})},
   evidence:{source:'Apple Music API catalog',playable:Boolean(a.playParams),hasLyrics:a.hasLyrics??null,contentRating:a.contentRating??null,
    releaseDate:a.releaseDate??null,url:a.url??null}};
 }
 const body=JSON.parse(await getText(`https://itunes.apple.com/lookup?${new URLSearchParams({id:catalogID,country:storefront,entity:'song'})}`));
 const item=body.results?.find(r=>r.kind==='song'&&String(r.trackId)===catalogID);
 if(!item)throw new Error(`iTunes lookup has no song ${catalogID} in storefront ${storefront}`);
 return {recording:{catalog_id:catalogID,artist:item.artistName,title:item.trackName,album:item.collectionName??null,duration:item.trackTimeMillis/1000,storefront,
  ...(accountStorefront?{account_storefront:accountStorefront}:{})},
  evidence:{source:'iTunes lookup (no MusicKit credentials; ISRC unknown)',playable:item.isStreamable??null,contentRating:item.trackExplicitness??null,
   releaseDate:item.releaseDate?.slice(0,10)??null,url:item.trackViewUrl??null}};
}

export async function resolveRecording(parsed,options={}) {
 return parsed.service==='spotify'?spotifyRecording(parsed.itemID,options):appleRecording(parsed.catalogID,parsed.storefront,options);
}
// Title, artist and duration without a catalog link: the old music-romanize
// request shape, which the app no longer sends. Useful for provider checks only.
export function manualRecording({title,artist,album=null,duration}) {
 if(!title||!artist||!Number.isFinite(duration)||duration<=0)throw new Error('--title, --artist and --duration (seconds) are required');
 return {recording:{artist,title,...(album?{album}:{}),duration},evidence:{source:'manual metadata (no catalog identity)'}};
}
