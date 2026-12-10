import test from 'node:test';
import assert from 'node:assert/strict';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {catalogProof} from '../helpers/netease-yrc.js';
import {f,stalled,row,longAudio,catalog,isHintBatch} from '../helpers/qq-legacy-outage.js';

// 吻別's shape under QQ's legacy-search outage (2026-12-09 on): every legacy
// search stalls about 5.7 s and answers 500, and Smartbox lists the measured
// row beside a long-audio item that names no singer. Through both services,
// QQ now answers with that row inside its own 6 s deadline (main: no QQ row).
const apple={artist:'Test',title:'Synthetic',album:'Example',duration:120,catalog_id:'1443431915',storefront:'us'};
const spotify={version:3,provider:'spotify',item_id:'1k0YFNylstvLBC3C5vPWP9',market:'US',
 metadata:{origin:'spotify',observation:'web_api',artists_complete:true,title:'Synthetic',artists:['Test'],album:'Example',duration_ms:120000}};
function service() {
 const qq=catalog({smartbox:()=>[row(123),longAudio(901)],legacy:stalled(5700),sheets:{123:f.providerQRC}});
 const api=new QQMusicAPI(),search=api.searchSong.bind(api),lyrics=api.getLyrics.bind(api);
 api.searchSong=(artist,title,context)=>search(artist,title,{...context,fetchFn:qq.fetchFn});
 api.getLyrics=(value,context)=>lyrics(value,{...context,fetchFn:qq.fetchFn});
 const pending=[];
 const handler=createMusicRomanizeService({redis:null,getCachedFn:async()=>null,setCachedFn:async()=>{},waitUntilFn:promise=>pending.push(promise),
  getAvailableAPIsFn:()=>[api],getMusicAPIFn:()=>api,speculativeDiscovery:false,
  resolveCatalogAliasesFn:async request=>{const aliases=[];Object.defineProperty(aliases,'resolution',{value:catalogProof(request)});return aliases;},
  lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
  detectLanguageFn:async()=>'en',getDefaultRomanizationSystemFn:()=>'none',logger:{info(){},error(){}}});
 return {qq,async call(body){const res=createMockRes();await handler(createMockReq({body:{...body,options:{lyric_sources_version:2,refresh:true}}}),res);await Promise.all(pending);return res;}};
}
for(const [name,body] of [['Apple Music',apple],['Spotify',{recording:spotify}]]) {
 test(`${name}: a legacy search stalling 5.7 s and answering 500 leaves QQ's Smartbox row selected inside QQ's 6 s deadline`,async()=>{
  const {qq,call}=service(),res=await call(body);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));
  assert.equal(res.body.metadata.source,'QQMusicAPI');assert.equal(res.body.song.id,123);
  assert.equal(res.body.metadata.lyric_timing.source,'qq:123:qrc');
  const searches=[...res.headers['Server-Timing'].matchAll(/QQMusicAPI_search;dur=([\d.]+)/g)].map(match=>Number(match[1]));
  assert.equal(searches.length,1,res.headers['Server-Timing']);
  assert.ok(searches[0]<6000,`QQ answered before its deadline (${searches[0]} ms)`);
  assert.ok(qq.calls.some(isHintBatch));
 });
}
