import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {spotifyMatchEvidence} from '../../api/utils/song-library/spotify-recording.js';
import {SPOTIFY_REVIEWED_SOURCE_CAPABILITY,reviewedDurationAllowance} from '../../api/utils/spotify-reviewed-source.js';
import {encryptQRC} from '../../api/utils/vendor/qq-qrc-codec.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';

// Reported 2026-12-10: Spotify 1ook7sIUeq8RPk7BYNlukK, 一剪梅 - 重制版 by
// Fei Yu-ching (221.412 s), got no lyrics. NetEase's rows for the remaster
// carry only its lyricist and composer; QQ 724608106 is the same remaster on
// 长江水 (台版), listed at 220 s and credited to 费玉清. The Spotify and QQ
// metadata are observed; the sheet's sung rows are synthetic.
const {recordings}=createRequire(import.meta.url)('../../api/data/spotify-reviewed-sources.json');
const appRemote={version:3,provider:'spotify',item_id:'1ook7sIUeq8RPk7BYNlukK',metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,
 title:'一剪梅 - 重制版',artists:['Fei Yu-ching'],artist_ids:['6aSJ9LaNaHOKiPchLDYGYl'],album:'长江水',duration_ms:221412}};
const {artist_ids:_omitted,...withoutIDMetadata}=appRemote.metadata,withoutID={...appRemote,metadata:withoutIDMetadata};
const custom={...appRemote,metadata:{...appRemote.metadata,observation:'web_api',artists_complete:true}};
const detail={id:724608106,mid:'000i7oyc20J7Pz',name:'一剪梅',title:'一剪梅 (重制版)',subtitle:'',interval:220,
 album:{id:102280327,mid:'0046wy4v3KmjkX',name:'长江水 (台版)',title:'长江水 (台版)'},
 singer:[{id:131,mid:'0040MELG3TS8OW',name:'费玉清',title:'费玉清'}]};
// QQ's header, heading and credit rows as the sheet has them, then three
// synthetic sung rows at the sheet's first-line, chorus and last-line times.
const sheet=['[ti:一剪梅 (重制版)]','[ar:费玉清]','[al:长江水 (台版)]','[by:krc转qrc工具]','[offset:0]',
 '[1140,6000]一剪梅 - 费玉清(1140,6000)','[7510,3000]词：娃娃(7510,3000)','[10860,3000]曲：陈信义（陈怡）(10860,3000)',
 '[27239,1600]春(27239,400)天(27639,400)的(28039,400)花(28439,400)','[82210,1600]开(82210,400)在(82610,400)山(83010,400)上(83410,400)',
 '[190900,1600]风(190900,400)吹(191300,400)过(191700,400)了(192100,400)'].join('\n')+'\n';
const qrc=encryptQRC(`<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="${sheet.replaceAll('&','&amp;').replaceAll('"','&quot;')}"/></LyricInfo></QrcInfos>`);
const reply=body=>({ok:true,status:200,headers:new Map(),json:async()=>body});
function qq(changes={}) {
 const searches=[],api=new QQMusicAPI();
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  // QQ's legacy search has answered HTTP 500 since 2026-12-09; a reviewed
  // request must not need it, or Smartbox.
  if(!payload){searches.push(new URL(url).pathname);return {ok:false,status:500,headers:new Map(),json:async()=>({})};}
  const body={code:0};
  for(const [key,entry] of Object.entries(payload))if(key!=='comm')body[key]=entry.method==='get_song_detail_yqq'
   ?{code:0,data:{track_info:{...structuredClone(detail),...changes}}}
   :{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc:entry.param.qrc,crypt:1,lyric:qrc}};
  return reply(body);
 };
 for(const name of ['searchSong','getRecording','getLyrics']) {
  const original=api[name].bind(api),at=name==='searchSong'?2:1;
  api[name]=(...args)=>{args[at]={...args[at],fetchFn};return original(...args);};
 }
 return {api,searches};
}
const service=api=>createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
 logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
async function call(api,value) {
 const res=createMockRes();await service(api)(createMockReq({body:{recording:value,options:{refresh:true,lyric_sources_version:3}}}),res);return res;
}

test('the reported 一剪梅 remaster answers with its reviewed QQ sheet in Default and Custom mode, read by ID',async()=>{
 for(const value of [appRemote,withoutID,custom]) {
  const {api,searches}=qq(),res=await call(api,value);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));
  assert.equal(String(res.body.song.id),'724608106');assert.equal(res.body.quality.synced,true);
  // QQ's `一剪梅 - 费玉清` heading and its two credit rows are not sung.
  assert.deepEqual(res.body.lines.map(line=>line.original),['春天的花','开在山上','风吹过了']);
  assert.deepEqual(res.body.song_details.credits.map(credit=>credit.original),['一剪梅 - 费玉清','词：娃娃','曲：陈信义（陈怡）']);
  assert.equal(spotifyMatchEvidence(res.body).artistAliasEvidence.policy,SPOTIFY_REVIEWED_SOURCE_CAPABILITY);
  assert.deepEqual(searches,[],'the reviewed source is read by ID');
 }
});
test('the reported 一剪梅 remaster gets no QQ answer once its source no longer matches the review',async()=>{
 // The allowance covers the request, never the listing: QQ's duration stays
 // pinned to the reviewed 220 s.
 for(const changes of [{interval:219},{interval:221},{album:{...detail.album,id:102280328}},{singer:[{...detail.singer[0],id:132}]},
  {name:'一剪梅 (Live)',title:'一剪梅 (Live)'},{subtitle:'伴奏'}]) {
  const {api,searches}=qq(changes),res=await call(api,appRemote);
  assert.notEqual(res.statusCode,200,JSON.stringify(changes));assert.deepEqual(searches,[],JSON.stringify(changes));
 }
});
test('another Spotify duration, title or credit for the same item is not the reviewed request',async()=>{
 for(const metadata of [{duration_ms:222500},{title:'一剪梅'},{artists:['费玉清']},{album:'长江水 (台版)'}]) {
  const {api,searches}=qq(),res=await call(api,{...appRemote,metadata:{...appRemote.metadata,...metadata}});
  assert.notEqual(res.statusCode,200,JSON.stringify(metadata));assert.ok(searches.length>0,'not the reviewed path');
 }
});
test('a reviewed entry widens the request duration only by its named allowance, never past the 3 s Spotify gate',()=>{
 for(const [entry,expected] of [[{},0.5],[{durationAllowance:1.5},1.5],[{durationAllowance:3},3],[{durationAllowance:3.01},0.5],
  [{durationAllowance:0.2},0.5],[{durationAllowance:'1.5'},0.5],[{durationAllowance:Number.NaN},0.5],[{durationAllowance:Infinity},0.5],[null,0.5]])
  assert.equal(reviewedDurationAllowance(entry),expected,JSON.stringify(entry));
 // The two 一剪梅 entries are the ones that need it: 220 s against 221.412 s.
 const remaster=recordings.filter(entry=>entry.request.item_id==='1ook7sIUeq8RPk7BYNlukK');
 assert.equal(remaster.length,2);
 for(const entry of remaster) {
  const gap=Math.abs(entry.source.duration-entry.request.metadata.duration_ms/1000);
  assert.ok(gap>0.5&&gap<=reviewedDurationAllowance(entry),entry.id);
 }
});
