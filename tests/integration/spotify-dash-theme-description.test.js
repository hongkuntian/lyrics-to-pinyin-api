import test from 'node:test';
import assert from 'node:assert/strict';
import {LRCAPI} from '../../api/music-apis/lrclib.js';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {makeDocument} from '../../api/utils/song-library/document.js';
import {shouldRetainLyricDocument} from '../../api/utils/song-library/lyric-retention.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';

// Reported Default-mode request (Spotify `2b3xiEbYupj2QpQPNP9o1R`, read back
// from production): Spotify writes the drama after its work, `- 《X》電視劇片尾曲`.
// LRCLIB's exact sheet is a toneless pinyin transcript; the same Ivyan release
// (无·果, 288 s) is also there in Han script under the bracketed description.
// The lyric words below are original regression fixtures.
const title='三寸天堂 - 《步步驚心》電視劇片尾曲';
const recording={version:3,provider:'spotify',item_id:'2b3xiEbYupj2QpQPNP9o1R',metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,
 title,artists:['Ivyan'],album:'無·果',duration_ms:288047}};
const pinyin={id:8102142,trackName:title,artistName:'Ivyan',albumName:'無·果',duration:288,syncedLyrics:'[00:33.45]Ce shi ge ci yi\n[03:40.00]Ce shi ge ci er'};
const han={id:26135191,trackName:'三寸天堂 (《步步惊心》电视剧片尾曲)',artistName:'Ivyan',albumName:'无·果',duration:288,syncedLyrics:'[00:33.45]测试歌词一\n[03:40.00]测试歌词二'};

const lookup=async(native)=>{
 const api=new LRCAPI(),search=api.searchSong.bind(api);
 api.searchSong=(artist,songTitle,context)=>search(artist,songTitle,{...context,fetchFn:async url=>{
  const parsed=new URL(url);
  return {ok:true,json:async()=>parsed.pathname.endsWith('/get')?pinyin:[pinyin,native]};
 }});
 const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],speculativeDiscovery:false,
  resolveCatalogAliasesFn:async()=>[],resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
  getProcessorFn:()=>({romanize:async text=>({romanized:text})}),logger:{info(){},error(){}}});
 const response=createMockRes();await service(createMockReq({body:{recording}}),response);
 assert.equal(response.statusCode,200,JSON.stringify(response.body));
 return response.body;
};

test('a Han sheet of the same release outranks the exact pinyin transcript across the dash and bracket description forms',async()=>{
 const body=await lookup(han);
 assert.equal(String(body.song.id),String(han.id));assert.equal(body.lines[0].original,'测试歌词一');
 // Production already stored the pinyin answer for this request; once it is
 // stale (a Latin-only fallback lives five minutes) the Han answer replaces it.
 const stored=makeDocument(recording,await lookup({...han,artistName:'Other Singer'}),SELECTION_REVISION);
 assert.equal(String(stored.response.song.id),String(pinyin.id));
 assert.equal(shouldRetainLyricDocument(stored,makeDocument(recording,body,SELECTION_REVISION),recording),false);
});
// Descriptions are informational, as for bracketed ones, and the ordinary
// rule does not require the album: the singer, version and duration decide.
test('the pinyin transcript stays the fallback when the Han sheet is another singer, version or length',async()=>{
 for(const change of [{trackName:'三寸天堂 (《步步惊心》电视剧插曲) (Live)'},{artistName:'Other Singer'},{duration:295}]) {
  const body=await lookup({...han,...change});
  assert.equal(String(body.song.id),String(pinyin.id),JSON.stringify(change));assert.equal(body.lines[0].original,'Ce shi ge ci yi');
 }
});
