import {fetchJSON} from './fetch-json.js';
import {normalizeRecordingText} from './recording-match.js';
import {parseYRC} from './netease-yrc.js';
import {verifiedCatalogProof} from './verified-lyric-context.js';
import {verifiedTimingAlias} from './vocal-timing.js';

const reviews=new Map([['893291710',{
  id:'ai-ru-chao-shui-893291710-netease-yrc-1',catalogID:'893291710',
  title:'愛如潮水',artists:['Jeff Chang','張信哲','장신철'],album:'永恆金曲 (典藏精選)',duration:272.640,
  sourceID:'28819834',sourceAlbumID:'2902141',sourceAlbum:'永恒金曲 影音典藏精选',
  sourceArtistID:'6454',sourceArtist:'张信哲',sourceDuration:272.506,
  revision:'ad24159b1083204c9f248afbc6feba833a5dce2b23361b4e11f52021ae541e19',
  reviewedDate:'2026-12-04',
}]]);
const provider='https://netease-cloud-music-api-gules-mu.vercel.app';
const same=(a,b)=>typeof a==='string'&&normalizeRecordingText(a)===normalizeRecordingText(b);
const close=(a,b,limit)=>Number.isFinite(a)&&Math.abs(a-b)<=limit;

export function reviewedWordTimingFor(request) {
  const review=reviews.get(request?.catalog_id);
  return review&&same(request.title,review.title)&&review.artists.some(artist=>same(request.artist,artist))
    &&same(request.album,review.album)&&close(request.duration,review.duration,0.5)?review:null;
}

function boundCatalogProof(request,proof) {
  const accepted=proof?.accepted_request;
  return proof?.version==='catalog-recording-1'&&/^apple:\d{1,20}$/.test(proof.canonical_recording_id??'')
    &&proof.requested?.catalog_id===request.catalog_id&&(proof.requested?.storefront??null)===(request.storefront??null)
    &&accepted?.catalog_id===request.catalog_id&&accepted.title===request.title&&accepted.artist===request.artist
    &&accepted.album===request.album&&accepted.duration===request.duration
    &&Array.isArray(proof.catalog_items)&&proof.catalog_items.some(item=>item?.catalog_id===request.catalog_id)&&proof.explicit!==true
    &&!(request.isrc&&proof.isrc&&request.isrc!==proof.isrc)
    &&(request.storefront==null||verifiedTimingAlias(proof,request,proof.canonical_recording_id));
}

export function permitsReviewedWordTiming(request,proof,catalogItems) {
  const review=reviewedWordTimingFor(request);
  return Boolean(review&&verifiedCatalogProof(proof,request)&&boundCatalogProof(request,proof)
    &&Array.isArray(catalogItems)&&catalogItems.some(item=>item.catalog_id===review.catalogID
      &&(request.storefront==null||item.storefront===request.storefront)
      &&same(item.title,review.title)&&review.artists.some(artist=>same(item.artist,artist))
      &&same(item.album,review.album)&&close(item.duration,review.duration,0.5)
      &&close(item.duration,request.duration,0.5)&&item.explicit!==true&&item.content_rating!=='explicit'
      &&!(request.isrc&&item.isrc&&request.isrc!==item.isrc)));
}

export function matchesReviewedWordTiming(response,request) {
  const review=reviewedWordTimingFor(request),timing=response?.metadata?.lyric_timing;
  return Boolean(review&&response?.metadata?.reviewed_recording?.id===review.id
    &&String(response.song?.id)===review.sourceID&&timing?.provider==='appleMusic'
    &&timing.recordingID===review.catalogID&&timing.source==='netease:'+review.sourceID+':yrc'
    &&timing.revision===review.revision&&boundCatalogProof(request,response.metadata.catalog_resolution));
}

export const reviewedWordTimingMarker=response=>response?.metadata?.reviewed_recording?.kind==='apple-yrc';

export async function readReviewedNetEaseWordTiming(review,{signal,fetchJSONFn=fetchJSON,expectedISRC}={}) {
  const controller=new AbortController();
  const readSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  const [detail,payload]=await Promise.all([
    fetchJSONFn(`${provider}/song/detail?ids=${review.sourceID}`,{signal:readSignal}),
    fetchJSONFn(`${provider}/lyric/new?id=${review.sourceID}`,{signal:readSignal}),
  ]).finally(()=>controller.abort());
  signal?.throwIfAborted();
  const raw=detail.songs?.[0];
  const performer=raw?.ar?.[0];
  if(detail.code!==200||detail.songs?.length!==1||String(raw?.id)!==review.sourceID
    ||!same(raw.name,review.title)||raw.originCoverType!==1||raw.explicit===true||expectedISRC&&raw.isrc&&raw.isrc!==expectedISRC
    ||String(raw.al?.id)!==review.sourceAlbumID||!same(raw.al?.name,review.sourceAlbum)
    ||raw.ar?.length!==1||String(performer?.id)!==review.sourceArtistID||!same(performer?.name,review.sourceArtist)
    ||!close(raw.dt/1000,review.sourceDuration,0.001)||payload.code!==200)return null;
  for(const sheet of [payload.yrc?.lyric,payload.lrc?.lyric]) {
    if(typeof sheet!=='string')continue;
    for(const [,tag,value] of sheet.matchAll(/^\s*\[(ar|al|ti):([^\]\r\n]*)\]\s*$/gim)) {
      const expected={ar:review.sourceArtist,al:review.sourceAlbum,ti:review.title}[tag.toLowerCase()];
      if(value.trim()&&!same(value,expected))return null;
    }
  }
  const song={id:raw.id,title:raw.name,artist:performer.name,album:raw.al.name,duration:raw.dt/1000,source:'netease'};
  const lyrics=parseYRC(payload.yrc?.lyric,{songId:song.id,duration:song.duration});
  return lyrics?.timingSource.revision===review.revision?{song,lyrics}:null;
}
