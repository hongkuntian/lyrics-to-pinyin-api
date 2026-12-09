import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBilingualArtistEvidence,recoveredArtistNames} from '../../api/utils/artist-alias-recovery.js';
import {recordingScore} from '../../api/utils/recording-match.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {NeteaseAPI} from '../../api/music-apis/netease.js';

const recording=(observation,label='Nicholas Teo張棟樑')=>({version:3,provider:'spotify',item_id:'558dTfMGywYbzFX0zVU4aC',metadata:{
  origin:'spotify',title:'当你孤单你会想起谁',artists:[label],artist_ids:['2met7Idcy1Ze7hnoUtpPmX'],album:'From Now On 新歌＋精选',
  duration_ms:255440,observation,artists_complete:observation==='web_api'}});
const raw=(id,performer=6480)=>({id,name:'当你孤单你会想起谁',artists:[{id:performer,name:'张栋梁'}],
  album:{id:1,name:'From Now On 新歌＋精选'},duration:255440});
const song=(id=191660,artistID='6480')=>({id,title:raw(id).name,source:'netease',artist:'张栋梁',creditedArtistNames:['张栋梁'],
  creditedArtistIDs:[artistID],album:raw(id).album.name,duration:255.44});
const profile={id:'6480',name:'张栋梁',names:['张栋梁','Nicholas Teo']};
const proof=(target,s= song(),p=profile)=>buildBilingualArtistEvidence(s,target,p,['6480']);

for(const observation of ['web_api','app_remote']) {
  test('bilingual whole labels retain unaltered recording and source identity: '+observation,()=>{
    for(const label of ['Nicholas Teo張棟樑','張棟樑NICHOLAS TEO']){
      const target=spotifySearchRequest(recording(observation,label));
      const s=song(),e=proof(target),bound={...s,artistAliasEvidence:e};
      assert.ok(e);assert.equal(e.spotifyRequestHash,target.spotifyRequestHash);
      assert.deepEqual(recoveredArtistNames(bound,target),[label]);
      assert.ok(recordingScore(bound,target)>=0);assert.ok(recordingScore(s,target)<0);
      assert.equal(recoveredArtistNames(bound,{...target,spotifyRequestHash:'a'.repeat(64)}),null);
      assert.equal(recoveredArtistNames({...bound,id:191661},target),null);
      assert.deepEqual(s.creditedArtistNames,['张栋梁']);
    }
  });
}

test('source profile cannot supply a substring, normalized Latin token boundaries, guest, generated accent or unrelated performer',()=>{
  for(const name of ['NicholasTeo張棟樑','Nich Teo張棟樑','Nicholas Teo/張棟樑','N Teo張棟樑','Nicholas Teo張棟樑Guest',
    'Nicholas Teo feat 張棟樑','Nicholás Teo張棟樑','Nicholas Teo張']){
    assert.equal(proof(spotifySearchRequest(recording('app_remote',name))),null,name);
  }
  const target=spotifySearchRequest(recording('web_api'));
  for(const bad of [{...profile,id:'777'}, {...profile,name:'Other'}, {...profile,names:['张栋梁','Nicholas Teo','NICHOLAS TEO']},
    {...profile,names:['张栋梁','Nicholás Teo']}, {...profile,names:['张栋梁','Nicholas','Teo']}]){
    assert.equal(proof(target,song(),bad),null);
  }
  for(const change of [{source:'qq'},{duration:255.941},{title:'Another'},{title:target.title+' (Live)'},{album:'Other'},
    {creditedArtistNames:['张栋梁','Guest']},{creditedArtistIDs:[]},{explicit:false},{isrc:'USABC2500002'}]){
    const req={...target,explicit:true,isrc:'USABC2500001'};
    assert.equal(proof(req,{...song(),...change}),null);
  }
});

async function withProvider({rows,profiles},action){
  const calls=[],api=new NeteaseAPI();
  const fetchFn=async input=>{
    const url=new URL(input),path=url.pathname;
    calls.push([path,url.searchParams.get('id')]);
    let body;
    if(path==='/search')body={code:200,result:{songs:rows}};
    else if(path==='/artist/detail'){
      const id=url.searchParams.get('id');
      body={code:200,data:{artist:profiles[id]}};
    } else if(path==='/song/detail'){
      const row=rows.find(r=>String(r.id)===url.searchParams.get('ids'));
      body={code:200,songs:[{...row,ar:row.artists,al:row.album,dt:row.duration}]};
    } else if(path.startsWith('/lyric'))body={code:200,lrc:{lyric:'[00:01.00]Synthetic fixture'}};
    else throw new Error('Unexpected route '+path);
    return new Response(JSON.stringify(body),{status:200});
  };
  await action(api,calls,fetchFn);
}

test('normal search and exact warm recheck share a cold ID profile, never export a fused name, and bypass the day memo',async()=>{
  const profiles={'6480':{id:6480,name:'张栋梁',aliases:['Nicholas Teo'],transNames:[]}};
  await withProvider({rows:[raw(191660)],profiles},async(api,calls,fetchFn)=>{
    const target=spotifySearchRequest(recording('app_remote')),credits=[];
    const context={...target,fetchFn,onVerifiedArtistCredits:credit=>credits.push(credit)};
    const cold=await api.searchSong(target.artist,target.title,context);
    assert.equal(cold.id,191660);assert.deepEqual(cold.creditedArtistNames,['张栋梁']);assert.deepEqual(credits,[]);
    assert.equal(calls.filter(([path])=>path==='/artist/detail').length,1);
    await assert.rejects(api.getRecording(191660,context));
    const warm={...context,bilingualArtistProof:cold.artistAliasEvidence};
    assert.deepEqual((await api.getRecording(191660,warm)).song.artistAliasEvidence,cold.artistAliasEvidence);
    profiles['6480']={id:6480,name:'张栋梁',aliases:['Another'],transNames:[]};
    await assert.rejects(api.getRecording(191660,warm));
    assert.deepEqual(credits,[]);
  });
});

test('independent profiles must resolve every eligible distinct performer before ranking',async()=>{
  const target=spotifySearchRequest(recording('web_api'));
  const primary={id:6480,name:'张栋梁',transNames:['Nicholas Teo']};
  for(const competitor of [{...primary,id:777},{...primary,id:777,alias:['Nicholas Teo','NICHOLAS TEO']},undefined,{...primary,id:999},{id:777,name:'张栋梁',aliases:'Nicholas Teo'}]){
    await withProvider({rows:[raw(191660),raw(191661,777)],profiles:{6480:primary,777:competitor}},async(api,calls,fetchFn)=>{
      await assert.rejects(api.searchSong(target.artist,target.title,{...target,fetchFn}));
    });
  }
  await withProvider({rows:[raw(191660),raw(191661,777)],profiles:{6480:primary,777:{id:777,name:'张栋梁',alias:['Another']}}},async(api,calls,fetchFn)=>{
    const accepted=await api.searchSong(target.artist,target.title,{...target,fetchFn});
    assert.equal(accepted.id,191660);assert.deepEqual(accepted.artistAliasEvidence.verifiedPerformerIDs,['6480','777']);
    await assert.rejects(api.getRecording(191660,{...target,fetchFn,bilingualArtistProof:accepted.artistAliasEvidence}));
  });
});
