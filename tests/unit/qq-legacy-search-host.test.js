import test from 'node:test';
import assert from 'node:assert/strict';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {qqIdentityFixture} from '../helpers/qq-artist-identity.js';
import {f,row,catalog,failure,deadline,isLegacy,isSmartbox} from '../helpers/qq-legacy-outage.js';

// 聽媽媽的話 (Spotify 4GKpv9f2Rqa9rThTJVivSM, App Remote, credit `Jay Chou`),
// reported 2026-12-13. QQ's Smartbox lists nothing for `听妈妈的话 Jay Chou`;
// only the legacy search (client_search_cp) lists QQ's 周杰伦 row. Measured that
// day with the same 8 queries: c.y.qq.com answered HTTP 500 to all 8, mostly
// after about 5.7 s; shc.y.qq.com answered all 8 with 30 rows in 1.6-4.4 s.
// The synthetic catalog answers the same way by host.
function lookup() {
 const identity=qqIdentityFixture();
 const songRow=row(123,{singer:identity.detail.singer,hint:'Test'});
 const qq=catalog({smartbox:()=>[],legacy:async()=>[songRow],sheets:{123:f.providerQRC}});
 const fetchFn=async(url,init)=>{
  const u=new URL(url);
  if(u.pathname.endsWith('client_search_cp')&&u.hostname!=='shc.y.qq.com')return failure(url);
  return qq.fetchFn(url,init);
 };
 const recording={...identity.recording,metadata:{...identity.recording.metadata,observation:'app_remote',artists_complete:false}};
 const target=spotifySearchRequest(recording),{artist,title,...context}=target,limit=deadline(6000);
 const run=new QQMusicAPI().searchSong(artist,title,{...context,fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS,
  resolveArtistIdentities:options=>identity.resolve(target.creditedArtistIDs,options)}).finally(limit.clear);
 return {run,calls:qq.calls};
}

test('QQ reads its legacy search from the host that answers it, so a row only that search lists is found',async()=>{
 const {run,calls}=lookup(),song=await run;
 assert.equal(song?.id,'123');assert.equal(song.lyricsData.timingSource.source,'qq:123:qrc');
 const legacy=calls.filter(isLegacy);
 assert.equal(legacy.length,1);assert.equal(legacy[0].url.origin,'https://shc.y.qq.com');
 // Smartbox stays on c.y.qq.com, which answers it.
 assert.ok(calls.filter(isSmartbox).every(c=>c.url.origin==='https://c.y.qq.com'));
});
