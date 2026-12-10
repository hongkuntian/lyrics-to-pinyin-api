import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {createArtistDiscoveryResolver} from '../../api/utils/artist-discovery.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {replay,qqReplay,hackenLeeIdentity,wait} from '../helpers/provider-dialect-replay.js';
import {selectedTextHash} from '../../api/utils/song-library/selected-source.js';

// The owner's 紅日 report on 2026-12-10: QQ's legacy search answered HTTP 500
// after about 5.7 s to every query, so the App Remote request kept LRCLIB
// with no dialect estimate although QQ's Smartbox listed 1829615. The
// captured Smartbox answers are kept: `红日 Hacken Lee` lists nothing and
// `红日 李克勤` lists 1829615. So the request's own Hacken Lee credit has no QQ
// route, and QQ answers in the service's 李克勤 retry, whose name the real
// artist discovery resolver takes from the request's Spotify artist ID (its
// Wikidata identity, with no network).
const recording=replay.hongri.recording;
const lrclibRows=['合成甲行','合成乙行','合成丙行','合成丁行','合成戊行','合成己行'];
const lrclib={name:'LRCAPI',searchSong:async(artist,title,context)=>{await wait(400,context.signal);
 return {id:'9217531',source:'lrclib',title:'紅日',artist:'Hacken Lee',creditedArtistNames:['Hacken Lee'],album:'紅日',duration:287};},
 getLyrics:async()=>({lines:lrclibRows.map((text,i)=>({text,timestamp:10+i*40})),partial:false})};
const stalled500=async(url,init)=>{await wait(5700,init.signal);return {ok:false,status:500,url:String(url),headers:new Map(),json:async()=>{throw new SyntaxError('empty body');}};};
const offline=async()=>{throw new Error('no network in this test');};

test('紅日 App Remote: with every legacy search stalling 5.7 s and answering 500, the 李克勤 retry yields QQ 1829615 with a Cantonese estimate inside each 6 s QQ deadline',async()=>{
 const source=qqReplay(replay.hongri,{legacy:stalled500});
 const handler=createSpotifyLyricsService({redis:null,getCachedFn:async()=>null,setCachedFn:async()=>{},waitUntilFn:promise=>promise,
  getAvailableAPIsFn:()=>[source.api,lrclib],resolveArtistIdentitiesFn:hackenLeeIdentity(),
  resolveArtistDiscoveryFn:createArtistDiscoveryResolver({fetchFn:offline,rateGate:async()=>{},appleCatalog:null}),
  detectLanguageFn:async()=>'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})}),hedgeDelayMs:0,providerTimeoutMs:6000,logger:{info(){},error(){}}});
 const res=createMockRes();
 await handler(createMockReq({body:{recording,options:{lyric_sources_version:2,refresh:true}}}),res);
 assert.equal(res.statusCode,200,JSON.stringify(res.body));
 const body=res.body;
 assert.equal(body.song_details.source,'qq');assert.equal(body.song_details.source_id,'1829615');
 assert.deepEqual(body.lines.map(line=>line.original),replay.syntheticRows);
 assert.deepEqual(body.metadata.language_details.provider_dialect,{version:'provider-dialect-1',source:{provider:'qq',id:'1829615'},language:'yue',label:'粤语',
  evidence_sha256:body.metadata.language_details.provider_evidence.semantic_sha256,text_sha256:selectedTextHash(body.lines.map(line=>line.original))});
 // The request's credit, then the 李克勤 retry; each QQ search answered
 // before its 6 s deadline.
 const searches=[...res.headers['Server-Timing'].matchAll(/QQMusicAPI_search;dur=([\d.]+)/g)].map(match=>Number(match[1]));
 assert.equal(searches.length,2,res.headers['Server-Timing']);
 assert.ok(searches.every(ms=>ms<6000),`QQ answered before each deadline (${searches.join(', ')} ms)`);
 // Each search sent the unchanged title first, and its theme recovery's
 // Smartbox query beside the stalled legacy search: `红日 Hacken Lee`
 // listed nothing, `红日 李克勤` listed 1829615.
 const smartbox=source.calls.filter(c=>!c.payload&&c.url.pathname.endsWith('smartbox_new.fcg')).map(c=>c.url.searchParams.get('key'));
 assert.deepEqual(smartbox,['红日 - 电视剧「他来自天堂」主题曲 Hacken Lee','红日 Hacken Lee','红日 - 电视剧「他来自天堂」主题曲 李克勤','红日 李克勤']);
});
