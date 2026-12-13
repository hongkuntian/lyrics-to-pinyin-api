import test from 'node:test';
import assert from 'node:assert/strict';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {f,row,catalog,fails,isSmartbox} from '../helpers/qq-legacy-outage.js';

// Reported 2026-12-12: Spotify 2WBVjfhKzYXc6fhdpT0TtC, `可不可以 - 抖音热歌` by
// 张紫豪. QQ's own edition check read the dash label as an edition, so its
// `可不可以` row was refused even once the shared title gate admitted it.
// The fixture sheet's header names `Synthetic` by `Test`.
const spotify={recordingProvider:'spotify',recordingItemID:'2WBVjfhKzYXc6fhdpT0TtC',creditedArtistsComplete:false,creditedArtistNames:['Test'],album:'Synthetic (抖音热歌)',duration:120};
const apple={album:'Synthetic (抖音热歌) - Single',duration:120,catalog_id:'1441957721'};
const search=(qq,title,context)=>new QQMusicAPI().searchSong('Test',title,{...context,fetchFn:qq.fetchFn});

for(const [name,context] of [['Spotify',spotify],['Apple Music',apple]]) {
 test(`${name}: QQ admits its own row for a title with a dash Douyin label`,async()=>{
  for(const title of ['Synthetic - 抖音热歌','Synthetic – 抖音熱歌','Synthetic (抖音热歌)']) {
   const qq=catalog({legacy:async()=>[row(123)],sheets:{123:f.providerQRC}});
   const song=await search(qq,title,context);
   assert.equal(song.id,'123',title);
   assert.ok(song.lyricsData.lines.some(line=>line.vocalTiming),title);
   // The legacy search asks for the title without the label.
   assert.ok(qq.calls.some(call=>call.url.searchParams.get('w')==='Test Synthetic'),title);
  }
 });
 test(`${name}: what the label never covers still refuses QQ's row`,async()=>{
  for(const [title,changes] of [['Synthetic - 抖音热歌',{songname:'Synthetic (Remix)'}],['Synthetic - 抖音热歌',{songname:'Synthetic (Live)'}],
   ['Synthetic - 抖音热歌',{interval:140}],['Synthetic - 抖音热歌 Remix',{}],['Synthetic (Live) - 抖音热歌',{}]]) {
   const qq=catalog({legacy:async()=>[row(123,changes)],sheets:{123:f.providerQRC}});
   await assert.rejects(search(qq,title,context),{code:'recording_mismatch'},`${title} ${JSON.stringify(changes)}`);
  }
 });
}

// QQ's legacy search has answered 500 since 2026-12-09, so Smartbox is its
// route: it listed nothing for `可不可以 - 抖音热歌 张紫豪` and QQ 213958134
// for `可不可以 张紫豪` (2026-12-12).
test('Smartbox is asked for the title without a closing dash Douyin label',async()=>{
 for(const [title,key] of [['Synthetic - 抖音热歌','Synthetic Test'],['Synthetic (抖音热歌)','Synthetic (抖音热歌) Test'],['Synthetic - 抖音热歌 Remix','Synthetic - 抖音热歌 Remix Test']]) {
  const qq=catalog({smartbox:asked=>asked==='Synthetic Test'?[row(123)]:[],legacy:fails,sheets:{123:f.providerQRC}});
  const answer=search(qq,title,spotify);
  if(key==='Synthetic Test')assert.equal((await answer).id,'123',title);
  else await assert.rejects(answer,undefined,title);
  assert.equal(qq.calls.find(isSmartbox).url.searchParams.get('key'),key,title);
 }
});
