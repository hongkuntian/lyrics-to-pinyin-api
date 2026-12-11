import test from 'node:test';
import assert from 'node:assert/strict';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {lyricResponseLifetimeMs} from '../../api/utils/lyric-selection.js';
import {yrcService,appleRequest,spotifyRequest} from '../helpers/netease-yrc.js';
import {libraryDB} from '../helpers/library-db.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';

// Every row is word-timed. The last cue ends at 239.5 s: inside NetEase's own
// 240 s recording, after the request's 239 s playback length.
const yrc=['[10000,2000](10000,1000,0)Synthetic (11000,1000,0)dawn','[60000,2000](60000,1000,0)Synthetic (61000,1000,0)sky',
 '[120000,2000](120000,1000,0)Quiet (121000,1000,0)river','[238000,1500](238000,700,0)Last (238700,800,0)light'].join('\n');

for(const [platform,recording] of [
 ['apple',{...appleRequest,duration:239}],
 ['spotify',{...spotifyRequest,metadata:{...spotifyRequest.metadata,duration_ms:239000}}],
])test(`${platform}: library freshness judges provider timing against the provider's duration`,async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 let loads=0;
 const source=yrcService({yrc}),loader=lyricLoader(source.service);
 const service=createSongLibraryService({store,loadLyrics:async(...args)=>{loads++;return loader(...args);},logger:{info(){},error(){}}});
 const call=async()=>{const req=createMockReq({body:{action:'lyrics',recording}});req.lyricaUser={id:'reader-a'};
  const res=createMockRes();await service(req,res);assert.equal(res.statusCode,200,JSON.stringify(res.body));return res.body.document;};
 const saved=await call();
 assert.equal(saved.response.metadata.lyric_timing.source,'netease:42:yrc');
 assert.equal(saved.response.song.duration,240);assert.equal(saved.response.lines.at(-1).vocalTiming.end,239.5);
 // The playback length decides completeness only, never whether timing is valid.
 assert.equal(lyricResponseLifetimeMs(saved.response,239),86400000);
 await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
 assert.equal((await call()).id,saved.id);assert.equal(loads,1,'a complete word-timed sheet is not looked up again after five minutes');
});

test('the playback length still decides completeness',()=>{
 const rows=['Morning light along the harbor wall','Paper boats are drifting out to sea','Every lantern answers in the dark',
  'Hold the rope until the tide turns back','We were singing louder than the rain'];
 const response={song:{id:'7',duration:60},quality:{synced:true,partial:false,instrumental:false},
  lines:rows.map((original,i)=>({original,timestamp:10+i*8}))};
 assert.equal(lyricResponseLifetimeMs(response),86400000);
 assert.equal(lyricResponseLifetimeMs(response,240),300000,'a sheet that stops at 42 s of a 240 s recording is an excerpt');
});
