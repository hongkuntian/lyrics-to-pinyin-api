import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createArtistIdentityResolver} from '../../api/utils/artist-identities.js';
import {claim} from './artist-identities.js';

// QQ metadata captured on 2026-12-09 (search rows, song details, album track
// lists; no lyric bodies) and synthetic encrypted sheets.
export const replay=JSON.parse(readFileSync(new URL('../fixtures/provider-dialect-replay.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
const wait=(ms,signal)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(abortError());
 const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(abortError());},{once:true});
});
function detailFor(section,value) {
 const saved=section.details[String(value)];if(saved)return structuredClone(saved);
 const row=[section.legacy,...Object.values(section.legacyByQuery??{})].flat().find(r=>r.songid===Number(value));if(!row)return null;
 return {track_info:{id:row.songid,mid:row.songmid,name:row.songname,title:row.songname,subtitle:row.subtitle??'',interval:row.interval,
  album:{id:row.albumid,mid:row.albummid,name:row.albumname},singer:row.singer}};
}
// The QQ adapter over the captured section. A query the section captured
// (`legacyByQuery`, `smartboxByQuery`, keyed by the exact `w`/`key` sent)
// answers with its own rows; any other legacy query answers `legacy` and any
// other Smartbox query answers `smartbox`. `delayMs` delays every request,
// `hang` never answers (until the caller aborts), `album` rewrites album
// lists and `detail` rewrites song details. `legacy(url,init)` may answer a
// legacy search itself (a response, or undefined for the captured rows).
export function qqReplay(section,{delayMs=0,hang=false,smartbox=[],album=value=>value,detail=value=>value,legacy}={}) {
 const calls=[];
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;calls.push({url:u,payload,at:Date.now()});
  if(legacy&&!payload&&!u.pathname.endsWith('smartbox_new.fcg')){const answer=await legacy(u,init);if(answer)return answer;}
  if(hang)await new Promise((_,reject)=>init.signal?.addEventListener('abort',()=>reject(abortError()),{once:true}));
  if(delayMs)await wait(delayMs,init.signal);
  let body;
  if(!payload) {
   const hints=section.smartboxByQuery?.[u.searchParams.get('key')]??smartbox;
   body=u.pathname.endsWith('smartbox_new.fcg')?{code:0,data:{song:{count:hints.length,itemlist:structuredClone(hints)}}}
    :{code:0,data:{song:{list:structuredClone(section.legacyByQuery?.[u.searchParams.get('w')]??section.legacy)}}};
  }else {
   body={code:0};
   for(const [key,entry] of Object.entries(payload)) {
    if(key==='comm')continue;
    if(entry.method==='get_song_detail_yqq'){const value=detailFor(section,entry.param.song_id);body[key]=value?{code:0,data:detail(value,entry.param.song_id)}:{code:2001};}
    else if(entry.method==='GetAlbumSongList'){const value=section.albums[entry.param.albumMid];body[key]=value?{code:0,data:album(structuredClone(value),entry.param.albumMid)}:{code:2001};}
    else {
     const hex=entry.param.qrc===1?(typeof section.qrc==='string'?(String(entry.param.songId)==='1829615'?section.qrc:null):section.qrc[String(entry.param.songId)]):null;
     body[key]=hex?{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc:1,crypt:1,lyric:hex}}:{code:24001};
    }
   }
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 const api=new QQMusicAPI(),search=api.searchSong.bind(api),getRecording=api.getRecording.bind(api),getLyrics=api.getLyrics.bind(api);
 api.searchSong=(artist,title,context)=>search(artist,title,{...context,fetchFn});
 api.getRecording=(songID,context)=>getRecording(songID,{...context,fetchFn});
 api.getLyrics=(songID,context)=>getLyrics(songID,{...context,fetchFn});
 return {api,calls,fetchFn};
}
// Wikidata identity for the request's Spotify artist ID: Hacken Lee, whose QQ
// singer MID names 李克勤 (P10410).
export function hackenLeeIdentity() {
 const spotify=replay.hongri.recording.metadata.artist_ids[0];
 const entity={id:'Q701',type:'item',lastrevid:701,labels:{en:{value:'Hacken Lee'},native:{value:'李克勤'}},aliases:{},
  claims:{P1902:[claim(spotify)],P10410:[claim(replay.hongri.qqSingerMID)]}};
 const fetchFn=async(url,options)=>{
  options?.signal?.throwIfAborted();const u=new URL(url);
  if(u.hostname==='query.wikidata.org')return new Response(JSON.stringify({results:{bindings:u.searchParams.get('query').includes(JSON.stringify(spotify))
   ?[{spotify:{type:'literal',value:spotify},entity:{type:'uri',value:'http://www.wikidata.org/entity/Q701'}}]:[]}}));
  return new Response(JSON.stringify({entities:u.searchParams.get('ids').split('|').includes('Q701')?{Q701:entity}:{}}));
 };
 return createArtistIdentityResolver({fetchFn});
}
export {wait};
