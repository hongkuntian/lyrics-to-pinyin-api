import {NeteaseAPI} from '../../api/music-apis/netease.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildArtistIdentityEvidence} from '../../api/utils/artist-alias-recovery.js';
import {recordingScore} from '../../api/utils/recording-match.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {createRequire} from 'node:module';

const links=createRequire(import.meta.url)('../../api/data/spotify-artist-links.json');
const cases=[
 ['Shirley Chen','你的酒馆对我打了烊',251428,'6i2lPTXmSUsJ2x7NMzsLeG','228859369','1341964346',251.428],
 ['Shirley Chen','灰姑娘',293247,'6ahwAT8mo2x9kC3ZJDBOCH','231979025','1956236291',293.276],
 ['Firdhaus','我們都是第一次做人',218969,'4hZXOzYgbNKndzLlFGrgSp','458535301'],
 ['Firdhaus','人生，起起落落落落落？',254067,'1VqdJfu2R0jnR1VGrTpqEB',null,'1994534364',254.067]
];
test('artist links have unambiguous endpoints',()=>{
 for(const key of ['spotifyID','qqID','qqMID','neteaseID'])assert.equal(new Set(links.map(l=>l[key])).size,links.length);
 for(const link of links) {
  assert.match(link.spotifyID,/^[A-Za-z0-9]{22}$/);
  assert.match(link.qqMID,/^\d{3}[A-Za-z0-9]{11}$/);
  for(const id of [link.qqID,link.neteaseID])assert.match(id,/^[1-9]\d+$/);
 }
});
for(const [name,title,ms,item_id,qqID,neteaseID,duration] of cases)for(const [source,id] of [['qq',qqID],['netease',neteaseID]])if(id)
test(`a verified artist can recover another release on ${source}: ${title}`,()=>{
 const link=links.find(l=>l.spotifyName===name),artist=link.nativeName;
 const request=spotifySearchRequest({version:3,provider:'spotify',item_id,metadata:{origin:'spotify',observation:'app_remote',
  artists_complete:false,title,artists:[name],artist_ids:[link.spotifyID],album:title,duration_ms:ms}});
 const performer={id:link[source+'ID'],name:artist,...(source==='qq'?{mid:link.qqMID}:{})};
 const song={source,id,title,artist,album:title,duration:source==='qq'?Math.floor(ms/1000):duration,
  creditedArtistNames:[artist],creditedArtistIDs:[performer.id],...(source==='qq'?{creditedArtistMIDs:[performer.mid]}:{})};
 const build=(s=song,r=request,evidence=[link])=>buildArtistIdentityEvidence(s,[performer],r,new Map(),evidence);
 assert.equal(recordingScore(song,request),-1);
 const proof=build();assert.ok(proof);
 const bound=JSON.parse(JSON.stringify({...song,artistAliasEvidence:proof}));
 assert.ok(recordingScore(bound,request)>=0);
 for(const change of [{creditedArtistIDs:undefined},{creditedArtistIDs:['A'.repeat(22)]},{creditedArtistNames:['Another']},
   {creditedArtistNames:[name,'Guest']},{album:title+' (Uncut)'},{duration:ms/1000+1},{recordingProvider:'apple'}]){
  assert.equal(build(song,{...request,...change}),null);
  assert.equal(recordingScore(bound,{...request,...change}),-1);
 }
 for(const change of [{album:'Other'},{title:title+' (Live)'},{album:title+' (Remastered)'},{artist:'Other'},
   {creditedArtistIDs:['555']},{creditedArtistNames:[artist,'Guest']},{duration:song.duration+1},...(source==='qq'?[{creditedArtistMIDs:['00000000000000']}]:[])]) {
  assert.equal(build({...song,...change}),null);
  assert.equal(recordingScore({...bound,...change},request),-1);
 }
 for(const change of [{id:'321'},{duration:song.duration+0.001},{source:'lrclib'}])
  assert.equal(recordingScore({...bound,...change},request),-1);
 // A different singer can have the same name, title, album and duration.
 // Give the adapter consistent credits for that singer, including on QQ.
 const other={...performer,id:'9999999'};
 const homonym={...song,creditedArtistIDs:[other.id]};
 assert.equal(buildArtistIdentityEvidence(homonym,[other],request,new Map(),[link]),null);
 assert.equal(recordingScore(bound,{...request,recordingItemID:'Z'.repeat(22)}),-1);
 assert.equal(recordingScore(bound,{...request,creditedArtistsComplete:true}),-1);
 assert.equal(build({...song,explicit:true},{...request,explicit:false}),null);
 assert.equal(build({...song,isrc:'AB1111111111'},{...request,isrc:'AB2222222222'}),null);
 assert.equal(build(song,request,[{...link,nativeName:'Different'}]),null);
 assert.equal(build(song,request,[link,{spotifyArtistID:link.spotifyID,qqSingerMIDs:['00000000000000'],neteaseArtistIDs:['300']}]),null);
});

test('a complete NetEase credit recovered by ID cannot export the name to another provider',async()=>{
 const link=links.find(item=>item.spotifyName==='Shirley Chen'),title='灰姑娘';
 const target=spotifySearchRequest({version:3,provider:'spotify',item_id:'6ahwAT8mo2x9kC3ZJDBOCH',metadata:{
  origin:'spotify',observation:'web_api',artists_complete:true,title,album:title,duration_ms:293247,
  artists:[link.spotifyName],artist_ids:[link.spotifyID],explicit:false}});
 const song={source:'netease',id:'1956236291',title,album:title,duration:293.276,artist:link.nativeName,
  creditedArtistNames:[link.nativeName],creditedArtistIDs:[link.neteaseID]};
 const context={...target,resolveArtistIdentities:async()=>[link],onVerifiedArtistCredits:()=>assert.fail('link crossed providers')};
 await new NeteaseAPI().resolveArtistAliases(song,[{id:link.neteaseID,name:link.nativeName}],target,context,
  new Map([[link.neteaseID,[link.nativeName]]]));
 assert.ok(song.artistAliasEvidence);
 assert.ok(recordingScore(song,target)>=0);
});
