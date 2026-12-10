import test from 'node:test';
import assert from 'node:assert/strict';
import {bareLanguageMarker,explainRecordingMatch,qqLanguageMarkerTitle} from '../../api/utils/recording-match.js';
import {replay,qqReplay,hackenLeeIdentity} from '../helpers/provider-dialect-replay.js';
import {requestArtistIdentities} from '../../api/utils/request-artist-identities.js';
import {QQMusicAPI} from '../../api/music-apis/qq.js';

const hongri={recordingProvider:'spotify',recordingItemID:'5lz95PLZn2Bizj5EYEaSXH',title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',
 duration:287.173,artist:'李克勤',creditedArtistNames:['李克勤'],creditedArtistsComplete:false};
const marked={source:'qq',id:'1829615',title:'红日 (粤语) (《他来自天堂》电视剧主题曲)',artist:'李克勤',creditedArtistNames:['李克勤'],album:'红日',duration:287,
 qqLanguageMarkerEvidence:{version:1,sourceID:'1829615',marker:'粤语'}};
const accepted=(song,request)=>explainRecordingMatch(song,request).accepted;

test('a bare trailing language marker is one bracket after the title, before any description',()=>{
 assert.deepEqual(bareLanguageMarker('红日 (粤语)'),{marker:'粤语',language:'yue',title:'红日'});
 assert.deepEqual(bareLanguageMarker('红日 (粤语) (《他来自天堂》电视剧主题曲)'),{marker:'粤语',language:'yue',title:'红日 (《他来自天堂》电视剧主题曲)'});
 assert.equal(bareLanguageMarker('K歌之王 (國語)').language,'cmn');
 assert.equal(bareLanguageMarker('K歌之王 （国语）').language,'cmn');
 for(const title of ['红日','红日 (粤语版)','红日 (国粤语)','(粤语) 红日','红日 (Live) (粤语)','红日 (粤语) (国语)','红日 (粤语) 混音','红日 - 粤语'])
  assert.equal(bareLanguageMarker(title),null,title);
});

test('an App Remote request admits a same-album QQ row whose title adds only a bare marker, with album evidence',()=>{
 assert.equal(accepted(marked,hongri),true);
 assert.equal(qqLanguageMarkerTitle(marked,hongri),'红日 (《他来自天堂》电视剧主题曲)');
 // Without the album evidence the marker is a title conflict, as before.
 const {qqLanguageMarkerEvidence,...unproved}=marked;
 assert.equal(explainRecordingMatch(unproved,hongri).reason,'title_conflict');
 // Evidence for another ID, another marker or a malformed record admits nothing.
 for(const evidence of [{version:1,sourceID:'4840993',marker:'粤语'},{version:1,sourceID:'1829615',marker:'国语'},{version:2,sourceID:'1829615',marker:'粤语'},
  {version:1,sourceID:'1829615',marker:'粤语',extra:true},null])
  assert.equal(accepted({...marked,qqLanguageMarkerEvidence:evidence},hongri),false,JSON.stringify(evidence));
});

test('marker admission keeps today\'s refusal for another album, a marked request, a complete credit, another source or another gate',()=>{
 assert.equal(accepted({...marked,album:'Hacken Lee No. 1 Hits'},hongri),false);
 assert.equal(accepted({...marked,album:undefined},hongri),false);
 assert.equal(accepted(marked,{...hongri,title:'紅日 (國語)'}),false);
 assert.equal(accepted(marked,{...hongri,title:'紅日 - 國語版'}),false);
 assert.equal(accepted(marked,{...hongri,creditedArtistsComplete:true}),false);
 assert.equal(accepted({...marked,source:'kugou'},hongri),false);
 assert.equal(accepted({...marked,duration:291},hongri),false);
 assert.equal(accepted({...marked,title:'红日 (粤语) (Live)'},hongri),false);
 assert.equal(accepted(marked,{...hongri,recordingProvider:undefined}),false);
});

const appRemote={recordingProvider:'spotify',creditedArtistsComplete:false};
const search=(section,request,options)=>{const replayed=qqReplay(section,options);return {replayed,result:replayed.api.searchSong(request.artist,request.title,{...request,...appRemote})};};

const queries=calls=>calls.filter(c=>!c.payload).map(c=>c.url.searchParams.get('key')??c.url.searchParams.get('w'));
test('紅日 李克勤: the unchanged full-title search selects nothing, and the recovery Smartbox search (QQ\'s real 4 rows) admits 1829615 after one album read',async()=>{
 // QQ's recorded Smartbox answer for `红日 李克勤`: 1829615 and three other 红日 rows.
 assert.deepEqual(replay.hongri.smartboxByQuery['红日 李克勤'].map(row=>row.id),['1829615','4840993','328158907','228550990']);
 const {replayed,result}=search(replay.hongri,hongri);
 const song=await result;
 assert.equal(song.id,'1829615');assert.deepEqual(song.qqLanguageMarkerEvidence,{version:1,sourceID:'1829615',marker:'粤语'});
 assert.equal(song.lyricsData.timingSource.source,'qq:1829615:qrc');
 // The stripped legacy search starts beside the album read (council round 4,
 // S4-R2), and the recovery Smartbox batch, the only request that reads a
 // sheet, still supplies the selected measured sheet.
 assert.deepEqual(queries(replayed.calls),['红日 - 电视剧「他来自天堂」主题曲 李克勤','李克勤 红日 - 电视剧「他来自天堂」主题曲','红日 李克勤','李克勤 红日']);
 assert.equal(replayed.calls.filter(c=>c.payload&&Object.values(c.payload).some(e=>e?.method==='GetPlayLyricInfo')).length,1);
 const hydrated=replayed.calls.find(c=>c.payload&&Object.keys(c.payload).includes('details_1829615'));
 assert.deepEqual(Object.keys(hydrated.payload).filter(k=>k.startsWith('details_')).sort(),['details_1829615','details_228550990','details_328158907','details_4840993']);
 const albums=replayed.calls.filter(c=>c.payload&&Object.values(c.payload).some(e=>e?.method==='GetAlbumSongList'));
 assert.equal(albums.length,1);assert.equal(albums[0].payload.album_0.param.albumMid,'002qrvMO1PsNxC');
 // The language evidence is the Smartbox batch's fresh detail of this exact ID.
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.source,{provider:'qq',id:'1829615'});
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw),[1,{id:146,value:'粤语'}]);
});

test('紅日 李克勤 without Smartbox rows: the stripped legacy search admits 1829615 and batches its detail with its first sheet',async()=>{
 const {smartboxByQuery,...legacyOnly}=replay.hongri;
 const {replayed,result}=search(legacyOnly,hongri);
 const song=await result;
 assert.equal(song.id,'1829615');assert.deepEqual(song.qqLanguageMarkerEvidence,{version:1,sourceID:'1829615',marker:'粤语'});
 assert.equal(song.lyricsData.timingSource.source,'qq:1829615:qrc');
 assert.deepEqual(queries(replayed.calls),['红日 - 电视剧「他来自天堂」主题曲 李克勤','李克勤 红日 - 电视剧「他来自天堂」主题曲','红日 李克勤','李克勤 红日']);
 const albums=replayed.calls.filter(c=>c.payload&&Object.values(c.payload).some(e=>e?.method==='GetAlbumSongList'));
 assert.equal(albums.length,1);assert.equal(albums[0].payload.album_0.param.albumMid,'002qrvMO1PsNxC');
 // B1: the legacy row's first sheet request carries its fresh detail, so the
 // language evidence is bound to this exact ID.
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.source,{provider:'qq',id:'1829615'});
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw),[1,{id:146,value:'粤语'}]);
});

test('another track with the same title stem on the album, or an unreadable album list, admits nothing',async()=>{
 for(const album of [
  value=>({...value,totalNum:value.totalNum+1,songList:[...value.songList,{songInfo:{id:1829699,mid:'000000000AAAAA',name:'红日',title:'红日',subtitle:''}}]}),
  value=>({...value,totalNum:value.totalNum+1,songList:[...value.songList,{songInfo:{id:1829699,mid:'000000000AAAAA',name:'红日',title:'红日 (国语)',subtitle:''}}]}),
  value=>({...value,totalNum:value.totalNum+1}),
  value=>({...value,albumMid:'000000000BBBBB'}),
  value=>({...value,songList:value.songList.filter(s=>s.songInfo.id!==1829615),totalNum:value.totalNum-1})]) {
  const {replayed,result}=search(replay.hongri,hongri,{album});
  await assert.rejects(result,{code:'recording_mismatch'});
  assert.equal(replayed.calls.filter(c=>c.payload&&Object.values(c.payload).some(e=>e?.method==='GetAlbumSongList')).length,1);
 }
});

test('a request carrying its own language marker, or a non-theme title, is searched byte for byte as before',async()=>{
 const {replayed,result}=search(replay.hongri,{...hongri,title:'紅日 (國語)',duration:236.506,album:'愛可以問誰'});
 await result.catch(()=>{});
 assert.equal(replayed.calls[0].url.searchParams.get('key'),'红日 (国语) 李克勤');
 assert.ok(replayed.calls.every(c=>!c.payload||!Object.values(c.payload).some(e=>e?.method==='GetAlbumSongList')));
 // An Apple-style request keeps its whole title, dash description included.
 const apple=qqReplay(replay.hongri);
 await apple.api.searchSong('李克勤','紅日 - 電視劇「他來自天堂」主題曲',{title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173}).catch(()=>{});
 assert.equal(apple.calls[0].url.searchParams.get('key'),'红日 - 电视剧「他来自天堂」主题曲 李克勤');
});

test('a cached QQ source hint is reused only after the same album check',async()=>{
 const ok=qqReplay(replay.hongri),fresh=await ok.api.getRecording('1829615',{...hongri,...appRemote});
 assert.equal(fresh.song.id,'1829615');assert.ok(fresh.song.qqLanguageMarkerEvidence);
 const crowded=qqReplay(replay.hongri,{album:value=>({...value,totalNum:value.totalNum+1,songList:[...value.songList,{songInfo:{id:1829699,mid:'000000000AAAAA',name:'红日',title:'红日'}}]})});
 await assert.rejects(crowded.api.getRecording('1829615',{...hongri,...appRemote}),{code:'recording_mismatch'});
});

test('紅日 Hacken Lee: QQ\'s real Smartbox answer is empty, and the stripped legacy search with the artist identity admits 1829615',async()=>{
 assert.deepEqual(replay.hongri.smartboxByQuery['红日 Hacken Lee'],[]);
 const ids=replay.hongri.recording.metadata.artist_ids,identities=requestArtistIdentities(hackenLeeIdentity(),ids);
 const request={...hongri,artist:'Hacken Lee',creditedArtistNames:['Hacken Lee'],creditedArtistIDs:ids,resolveArtistIdentities:options=>identities.read(options)};
 const replayed=qqReplay(replay.hongri);
 try {
  const song=await replayed.api.searchSong('Hacken Lee',hongri.title,request);
  assert.equal(song.id,'1829615');assert.equal(song.qqLanguageMarkerEvidence.marker,'粤语');assert.ok(song.artistAliasEvidence);
  assert.deepEqual(queries(replayed.calls),['红日 - 电视剧「他来自天堂」主题曲 Hacken Lee','Hacken Lee 红日 - 电视剧「他来自天堂」主题曲','红日 Hacken Lee','Hacken Lee 红日']);
  assert.deepEqual(song.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw),[1,{id:146,value:'粤语'}]);
 }finally{identities.close();}
});

// 相思風雨中 (湯寶如, Spotify album 真情流露-張學友): QQ's real answers. The
// unchanged full-title search has no Smartbox rows and one exact legacy row in
// the duration window, 164395. The stripped Smartbox query would add three
// compilation and live duplicates that tie with it, so a stripped-first search
// refuses all of them.
const xiangsi={recordingProvider:'spotify',recordingItemID:'7hy3flRwOGhxa2YJKbgjPl',title:'相思風雨中 - 電視劇「出位江湖」插曲',album:'真情流露-張學友',
 duration:252.6,artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
test('相思風雨中: the unchanged full-title search selects 164395 and runs no recovery search',async()=>{
 const {replayed,result}=search(replay.xiangsi,xiangsi);
 const song=await result;
 assert.equal(song.id,'164395');assert.equal(song.album,'真情流露');
 assert.deepEqual(queries(replayed.calls),['相思风雨中 - 电视剧「出位江湖」插曲 汤宝如','汤宝如 相思风雨中 - 电视剧「出位江湖」插曲']);
 assert.equal(song.qqLanguageMarkerEvidence,undefined);
 // B1: its language evidence is bound to this exact ID.
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.source,{provider:'qq',id:'164395'});
});

test('a recovery search runs only for a Spotify theme title, at most once, and leaves the first answer when it finds nothing',async()=>{
 // No theme description: one search, as before.
 const plain=qqReplay(replay.hongri,{smartbox:[]});
 await assert.rejects(plain.api.searchSong('李克勤','紅日',{...hongri,...appRemote,title:'紅日',duration:200}),{code:'recording_mismatch'});
 assert.deepEqual(queries(plain.calls),['红日 李克勤','李克勤 红日']);
 // An Apple-style request keeps one full-title search.
 const apple=qqReplay(replay.hongri);
 await assert.rejects(apple.api.searchSong('李克勤','紅日 - 電視劇「他來自天堂」主題曲',{title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173}),{code:'recording_mismatch'});
 assert.deepEqual(queries(apple.calls),['红日 - 电视剧「他来自天堂」主题曲 李克勤','李克勤 红日 - 电视剧「他来自天堂」主题曲']);
 // A recovery search that selects nothing answers as the first search did.
 const crowded=search(replay.hongri,hongri,{album:value=>({...value,totalNum:value.totalNum+1})});
 await assert.rejects(crowded.result,{code:'recording_mismatch'});
 assert.equal(queries(crowded.replayed.calls).length,4);
});

test('a recovery search stops at QQ\'s optional-work margin and leaves the first answer',async()=>{
 // The first search answers, then the recovery search stalls on Smartbox.
 let searches=0;
 const replayed=qqReplay(replay.hongri);
 const fetchFn=async(url,init={})=>{
  if(!init.body&&++searches>2)await new Promise((_,reject)=>init.signal?.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{name:'AbortError'})),{once:true}));
  return replayed.fetchFn(url,init);
 };
 const started=Date.now();
 await assert.rejects(new QQMusicAPI().searchSong('李克勤',hongri.title,{...hongri,...appRemote,fetchFn,providerDeadlineAtMS:Date.now()+600}),{code:'recording_mismatch'});
 assert.ok(Date.now()-started<600,'the recovery ends before the provider deadline');
 assert.equal(searches,3);
});

const kge=(title,album,duration)=>({recordingProvider:'spotify',title,album,duration,artist:'陈奕迅',creditedArtistNames:['陈奕迅'],creditedArtistsComplete:false});
test('K歌之王: each Spotify album selects its own same-album marked QQ row instead of the piano instrumental',async()=>{
 const mandarin=await search(replay.kge,kge('K歌之王','反正是我',218.05)).result;
 assert.equal(mandarin.id,'8715');assert.equal(mandarin.qqLanguageMarkerEvidence.marker,'国语');
 assert.deepEqual(mandarin.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw.value??o.raw),[0,'国语']);
 const cantonese=await search(replay.kge,kge('K歌之王','打得火熱',222.351)).result;
 assert.equal(cantonese.id,'4907901');assert.equal(cantonese.qqLanguageMarkerEvidence.marker,'粤语');
 // A complete (Web API) credit keeps today's selection: the off-album instrumental.
 const web=await qqReplay(replay.kge).api.searchSong('陈奕迅','K歌之王',{...kge('K歌之王','反正是我',218.05),creditedArtistsComplete:true});
 assert.equal(web.id,'5171046');
});
