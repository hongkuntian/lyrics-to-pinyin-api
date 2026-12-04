import test from 'node:test';
import assert from 'node:assert/strict';
import {spotifyRecording,spotifyRequestHash,spotifyRecordingKey,spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {recordingScore,findRecording} from '../../api/utils/recording-match.js';

const native=()=>({version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',metadata:{
  origin:'spotify',observation:'app_remote',artists_complete:false,title:'Synthetic Song',artists:['Artist'],album:'Synthetic Album',duration_ms:240000
}});
const source=extra=>({id:'source',title:'Synthetic Song',artist:'Artist',creditedArtistNames:['Artist'],album:'Synthetic Album',duration:240,...extra});

test('native and Web observations share recording identity but bind different evidence',()=>{
  const a=native(),b={...a,metadata:{...a.metadata,observation:'web_api',artists_complete:true}};
  assert.deepEqual(spotifyRecording(a),a);assert.deepEqual(spotifyRecording(b),b);
  assert.equal(spotifyRecordingKey(a),spotifyRecordingKey(b));assert.notEqual(spotifyRequestHash(a),spotifyRequestHash(b));
  assert.equal(spotifySearchRequest(a).creditedArtistsComplete,false);
  assert.throws(()=>spotifyRecording({...a,version:2}),{code:'invalid_recording'});
  for(const metadata of [{...a.metadata,observation:'unknown'},{...a.metadata,artists_complete:true},
    {...a.metadata,artists:['Artist','Guest']},{...a.metadata,artists_complete:undefined}])assert.throws(()=>spotifyRecording({...a,metadata}),{code:'invalid_recording'});
});

test('an App Remote credit may carry its one observed artist ID without becoming complete catalog data',()=>{
  const a=native(),b={...a,metadata:{...a.metadata,artist_ids:['1123456789ABCDEFGHIJKL']}};
  assert.deepEqual(spotifyRecording(b),b);
  assert.equal(spotifyRecordingKey(a),spotifyRecordingKey(b));assert.notEqual(spotifyRequestHash(a),spotifyRequestHash(b));
  const request=spotifySearchRequest(b);
  assert.deepEqual(request.creditedArtistIDs,['1123456789ABCDEFGHIJKL']);assert.equal(request.creditedArtistsComplete,false);
  assert.ok(recordingScore(source({artist:'Artist & Guest',creditedArtistNames:['Artist','Guest']}),request)>=0);
  for(const metadata of [{...b.metadata,artist_ids:['1123456789ABCDEFGHIJKL','2123456789ABCDEFGHIJKL']},
    {...b.metadata,artists:['Artist','Guest'],artist_ids:['1123456789ABCDEFGHIJKL','2123456789ABCDEFGHIJKL']},
    {...b.metadata,artist_ids:[]},{...b.metadata,artist_ids:['spotify:artist:1123456789ABCDEFGHIJKL']},{...b.metadata,artist_ids:['1123456789ABCDEFGHIJK']},
    {...b.metadata,artists_complete:true},{...b.metadata,isrc:'USABC2600001'},{...b.metadata,explicit:false}])
    assert.throws(()=>spotifyRecording({...b,metadata}),{code:'invalid_recording'});
});

test('the reported App Remote request hashes its observed artist ID like the native app',()=>{
  // Shared with LyricaTests/SpotifyRecordingTests.swift appRemoteRequestCarriesOnlyItsOwnObservedArtistID.
  const title='红尘慌慌 (《百花杀》影视剧主题曲/片尾曲)';
  const r={version:3,provider:'spotify',item_id:'3W8F4cWZ63V5SZIRIyXSBi',metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,
    title,artists:['Zhou Shen'],artist_ids:['0BezPR1Hn38i8qShQKunSD'],album:title,duration_ms:273000}};
  const {artist_ids:_omitted,...plain}=r.metadata;
  assert.equal(spotifyRecordingKey(r),'38e217a86038565b9a1520ddddc4909442b487fc8411c174eb54096f3beee600');
  assert.equal(spotifyRequestHash(r),'ca6a593a4d062eb782a46b0089d9ccff4a44571f57ae349ba03bcf09fe849fc4');
  assert.equal(spotifyRequestHash({...r,metadata:plain}),'8bb37f422d56154d9b313b7e03f7c5bdc0b8b368b9ef71d0c6afa8d594e0d847');
});

test('incomplete native credits admit known contributors without inventing a complete list',()=>{
  const request=spotifySearchRequest(native());
  assert.ok(recordingScore(source(),request)>=0);
  assert.ok(recordingScore(source({artist:'Artist & Guest',creditedArtistNames:['Artist','Guest']}),request)>=0);
  assert.equal(recordingScore(source({artist:'Cover Artist',creditedArtistNames:['Cover Artist']}),request),-1);
  assert.equal(recordingScore(source({artist:'Artist & Unknown',creditedArtistNames:undefined}),request),-1);
  const full={...request,creditedArtistsComplete:true};
  assert.equal(recordingScore(source({creditedArtistNames:['Artist','Guest']}),full),-1);
});

test('native metadata keeps guest, version, duration, identity and ambiguity rejection',()=>{
  const request=spotifySearchRequest(native());
  assert.equal(recordingScore(source(),{...request,title:'Synthetic Song (feat. Guest)'}),-1);
  assert.ok(recordingScore(source({creditedArtistNames:['Artist','Guest']}),{...request,title:'Synthetic Song (feat. Guest)'})>=0);
  for(const extra of [{duration:244},{title:'Synthetic Song (Live)'},{album:'Synthetic Album (Remastered)'},
    {creditedArtistNames:[]},{isrc:'USABC2600002'}]) {
    assert.equal(recordingScore(source(extra),{...request,isrc:'USABC2600001'}),-1);
  }
  assert.throws(()=>findRecording([source({id:'one'}),source({id:'two'})],request),{reason:'duplicate_candidates'});
  const r=native();assert.notEqual(spotifyRecordingKey(r),spotifyRecordingKey({...r,item_id:'1123456789ABCDEFGHIJKL'}));
});
