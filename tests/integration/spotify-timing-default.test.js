import test from 'node:test';
import assert from 'node:assert/strict';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {bindReviewedSpotifySource} from '../../api/utils/spotify-reviewed-source.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {libraryDB} from '../helpers/library-db.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';

const recording={version:3,provider:'spotify',item_id:'1ZeVIrCWzEmsJexkrgvjFv',metadata:{
 origin:'spotify',observation:'app_remote',artists_complete:false,title:'小幸運',artists:['Hebe Tien'],
 artist_ids:['14bJhryXGk6H6qlGzwj3W5'],album:'小幸運',duration_ms:265521}};
const revision='be8946e2ca5c90d9cf6320d9123c29170d3f8d755e3d603a8c104b6c9c65a541';
const labels={albumID:1187930,displayTitle:'小幸运',subtitle:'《我的少女时代》电影主题曲'};
const song={source:'qq',id:'104838718',title:'小幸运',artist:'田馥甄',album:'我的少女时代 电影原声带',
 duration:263,creditedArtistNames:['田馥甄'],creditedArtistIDs:['4701']};
// Synthetic words at observed first and chorus times. The corpus exercises
// the actual encrypted, redacted provider response and its content digest.
const line=timestamp=>({text:'春',timestamp,vocalTiming:{end:timestamp+1,segments:[
 {text:'春',utf16Start:0,utf16Length:1,start:timestamp,end:timestamp+1,
  syllables:[{text:'春',utf16Start:0,utf16Length:1,start:timestamp,end:timestamp+1}]}]}});
const raw={source:'qq',songId:song.id,timingSource:{source:'qq:104838718:qrc',revision},durationResolution:1,
 lines:[line(12.787),line(83.423),line(192.716)]};
const lrclib={name:'LRCAPI',searchSong:async()=>({source:'lrclib',id:'8342575',title:'小幸運',artist:'Hebe Tien',album:'小幸運',duration:266}),
 getLyrics:async()=>({source:'lrclib',songId:'8342575',lines:[{text:'春天',timestamp:15},{text:'秋天',timestamp:86}]})};
function loader({sheet=raw,listing=labels,enabled=true}={}) {
 const qq={name:'QQMusicAPI',supportsVocalTiming:true,
  searchSong:async(artist,title,context)=>bindReviewedSpotifySource(song,listing,{...context,artist,title}),
  getLyrics:async()=>sheet};
 return lyricLoader(createMusicRomanizeService({redis:null,logger:{info(){},error(){}},resolveArtistIdentitiesFn:async()=>[],
  resolveArtistDiscoveryFn:async()=>null,getAvailableAPIsFn:()=>enabled?[lrclib,qq]:[lrclib],hedgeDelayMs:0}));
}

test('Spotify 小幸運 gets the reviewed QQ clock exactly once, including on a warm read',async()=>{
 const load=loader(),before=structuredClone(raw);
 for(const refresh of [true,false,true]) {
  const result=await load(recording,{sourceVersion:3,refresh});
  assert.equal(String(result.song.id),song.id);
  assert.equal(result.metadata.timing_correction?.offset_ms,2800);
  assert.equal(result.recordingBinding.synchronizationEligible,true);
  assert.deepEqual(result.lines.map(l=>l.timestamp),[15.587,86.223,195.516]);
  const vocal=result.lines[1].vocalTiming;
  assert.equal(vocal.end,87.223);
  for(const cue of [vocal.segments[0],vocal.segments[0].syllables[0]])assert.deepEqual([cue.start,cue.end],[86.223,87.223]);
  assert.deepEqual(raw,before);
 }
});

test('another recording, listing, QRC revision, unsafe cue or missing provider never inherits the shift',async()=>{
 const target=spotifySearchRequest(recording);
 for(const change of [{recordingItemID:'0123456789ABCDEFGHIJKL'},{duration:target.duration-0.001},
  {creditedArtistIDs:['0123456789ABCDEFGHIJKL']},{title:'小幸運 (Live)'},{album:'Other'}])
  assert.equal(bindReviewedSpotifySource(song,labels,{...target,...change}),song);
 for(const options of [{listing:{...labels,albumID:1187931}},{sheet:{...raw,timingSource:{...raw.timingSource,revision:'a'.repeat(64)}}},
  {sheet:{...raw,lines:[line(12),line(262)]}},{enabled:false}]) {
  const result=await loader(options)(recording,{sourceVersion:3});
  assert.equal(String(result.song.id),'8342575');assert.equal(result.lines[0].timestamp,15);
  assert.equal(result.metadata.timing_correction,undefined);
 }
});

test('library upgrades LRCLIB, reopens the corrected document and keeps it through a provider outage',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const phone={...recording,metadata:{...recording.metadata,duration_ms:265522}};
 const open=async(loadLyrics,refresh=false)=>{
  const req=createMockReq({body:{action:'lyrics',recording:phone,lyric_sources_version:3,...(refresh?{refresh}: {})}});
  req.lyricaUser={id:'reader-a'};
  const res=createMockRes();await createSongLibraryService({store,loadLyrics})(req,res);
  assert.equal(res.statusCode,200,JSON.stringify(res.body?.code));return res.body.document;
 };
 const old=await open(loader({enabled:false}));
 assert.equal(String(old.response.song.id),'8342575');
 const current=await open(loader());
 assert.equal(current.response.lines[1].timestamp,86.223);
 assert.notEqual(current.timingRevision,old.timingRevision);
 let calls=0;
 const reopened=await open(async()=>{calls++;throw new Error('unnecessary lookup');});
 assert.equal(calls,0);assert.equal(reopened.id,current.id);
 assert.equal((await open(loader({enabled:false}),true)).id,current.id);
});

test('App Remote reports the artist ID independently of rounding and each observation keeps its binding',async()=>{
 const {artist_ids:_omitted,...withoutID}=recording.metadata;
 const custom={...recording.metadata,observation:'web_api',artists_complete:true,explicit:false};
 const load=loader(),requests=new Set();
 const remote=[265521,265522].flatMap(duration_ms=>[{...recording.metadata,duration_ms},{...withoutID,duration_ms}]);
 for(const metadata of [...remote,custom,{...custom,isrc:'TWD951562101'}]) {
  const result=await load({...recording,metadata},{sourceVersion:3});
  assert.equal(result.metadata.lyric_timing?.source,'qq:104838718:qrc',JSON.stringify(metadata));
  assert.equal(result.lines[0].timestamp,15.587);
  requests.add(result.recordingBinding.requestHash);
 }
 assert.equal(requests.size,6);
 for(const metadata of [{...withoutID,duration_ms:265520},{...recording.metadata,duration_ms:265523},
  {...recording.metadata,duration_ms:265522,artist_ids:['0123456789ABCDEFGHIJKL']},
  {...custom,duration_ms:265522},{...custom,isrc:'TWD951562102'},{...custom,explicit:true}]) {
  const result=await load({...recording,metadata},{sourceVersion:3});
  assert.equal(String(result.song.id),'8342575');
 }
 const legacy=await load(recording,{sourceVersion:1});
 assert.equal(String(legacy.song.id),'8342575');
});
