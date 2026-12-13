import test from 'node:test';
import assert from 'node:assert/strict';
import {bindReviewedSpotifySource,reviewedSpotifySourceID} from '../../api/utils/spotify-reviewed-source.js';
import {recordingScore} from '../../api/utils/recording-match.js';
import {spotifySearchRequest,validSpotifyCandidate} from '../../api/utils/song-library/spotify-recording.js';

const recording={version:3,provider:'spotify',item_id:'76AjXOzvCauY58DAnYP0Md',metadata:{origin:'spotify',observation:'app_remote',
 artists_complete:false,title:'神話．情話',artists:['Wakin Chau'],artist_ids:['6wcIBaOvA9XNGgPujYZZ7L'],album:'周華健 & Friends',duration_ms:244785}};
const request=spotifySearchRequest(recording);
const listing={albumID:65153,displayTitle:'神话·情话',subtitle:'《天下有情人》粤语版|《神雕侠侣》电视剧主题曲'};
const song={source:'qq',id:'772696',title:listing.displayTitle+' ('+listing.subtitle+')',album:'周华健 & Friends',duration:266,
 artist:'周华健 & 齐豫',creditedArtistNames:['周华健','齐豫'],creditedArtistIDs:['96','60']};
const bind=(target=request,changes={},labels={})=>bindReviewedSpotifySource({...song,...changes},{...listing,...labels},target);

test('only the reviewed App Remote clock can recover the exact QQ listing beyond the normal duration limit',()=>{
 assert.equal(reviewedSpotifySourceID(request,'qq'),'772696');
 assert.ok(recordingScore(bind(),request)>=0);
 assert.ok(recordingScore(song,request)<0);
 for(const change of [{recordingItemID:'XXXXXXXXXXXXXXXXXXXXXX'},{duration:244.784},{duration:244.786},{duration:245},{duration:260},
  {title:'神話．情話 (Live)'},{album:'Friends'},{creditedArtistIDs:undefined},{creditedArtistsComplete:true},{creditedArtistIDs:['XXXXXXXXXXXXXXXXXXXXXX']}]) {
  const target={...request,...change};
  assert.ok(recordingScore(bind(target),target)<0);
  assert.ok(recordingScore(bind(),target)<0);
 }
 for(const candidate of [bind(request,{duration:267}),bind(request,{id:'772697'}),bind(request,{creditedArtistIDs:['60','96']}),
  bind(request,{}, {subtitle:''}),bind(request,{}, {albumID:65154})])assert.ok(recordingScore(candidate,request)<0);
});

test('a short-clock candidate needs the reviewed measured sheet on cache and library reads',()=>{
 const candidate=bind();
 const timing={provider:'spotify',recordingID:recording.item_id,source:'qq:772696:qrc',revision:'d2270d02f4891fa81ae85e741f7a26389b39f10fe442ccc195821f2b304fb374'};
 const lines=Array.from({length:62},(_,i)=>{
  const count=i<51?8:7,start=50+i*3;
  return {original:'唱'.repeat(count),timestamp:start,vocalTiming:{end:start+2,segments:Array.from({length:count},(_,j)=>({
   text:'唱',utf16Length:1,utf16Start:j,start:start+j/4,end:start+(j+1)/4
  }))}};
 });
 const response={song:{id:'772696',duration:266},metadata:{source:'QQMusicAPI',lyric_timing:timing},lines};
 assert.ok(validSpotifyCandidate(candidate,recording,response));
 assert.equal(validSpotifyCandidate(undefined,recording,response),false);
 for(const changed of [{metadata:{source:'QQMusicAPI'}},{metadata:{...response.metadata,source:'LRCAPI'}},{metadata:{...response.metadata,lyric_timing:{...timing,revision:'a'.repeat(64)}}},{lines:[]},
  {lines:[...response.lines.slice(0,-1),{...response.lines.at(-1),vocalTiming:{...response.lines.at(-1).vocalTiming,end:245}}]}])
  assert.equal(validSpotifyCandidate(candidate,recording,{...response,...changed}),false);
});
