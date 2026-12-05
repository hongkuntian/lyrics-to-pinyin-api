import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanLyrics} from '../../api/utils/lyric-quality.js';
import {applyTimingCorrection,timingFingerprint} from '../../api/utils/timing-corrections.js';
import {qualifyLyricTiming,responseTimingNeedsRefresh} from '../../api/utils/timing-plausibility.js';
import {timingQuality,measuredVocalCoverage,needsTimingDiscovery,chooseMeasuredLyricCandidate,lyricResponseLifetimeMs} from '../../api/utils/lyric-selection.js';
import {parseKRC} from '../../api/utils/kugou-krc.js';

const candidate=(id='42',step=4)=>({song:{id,duration:215},api:{name:'KugouAPI'},lyrics:parseKRC(
 Array.from({length:8},(_,index)=>`[${Math.round((1+index*step)*1000)},20]<0,10,0>Invented first<10,10,0> invented second`).join('\n'),{songId:id,duration:215})});
test('known corrupt Kugou edition is quarantined across KRC and LRC, without discarding words',()=>{
 for(const measured of [true,false]){
  const value=candidate('468823329');if(!measured){delete value.lyrics.timingSource;for(const row of value.lyrics.lines)delete row.vocalTiming;}
  const before=structuredClone(value),result=qualifyLyricTiming(value);
  assert.equal(timingQuality(value).usable,false);assert.equal(measuredVocalCoverage(value).covered,0);
  assert.equal(needsTimingDiscovery(value),true);assert.deepEqual(value,before);
  assert.deepEqual(result.lyrics.lines.map(row=>row.text),value.lyrics.lines.map(row=>row.text));
  assert.ok(result.lyrics.lines.every(row=>row.timestamp===null&&!row.vocalTiming));assert.equal(result.lyrics.timingSource,undefined);
  assert.equal(qualifyLyricTiming(result),result);
 }
});
test('collapsed full rows and tiny meaningful cues cannot qualify as measured complete',()=>{
 const value=candidate('42',0.04),result=qualifyLyricTiming(value);
 assert.notEqual(result,value);assert.equal(timingQuality(value).usable,false);
 assert.equal(measuredVocalCoverage(value).complete,false);
 const good={song:{id:9,duration:215},lyrics:{source:'lrclib',lines:[{text:'Invented opening',timestamp:2},{text:'Invented ending',timestamp:20}]}};
 assert.equal(chooseMeasuredLyricCandidate(value,good),good);
});
test('ordinary cadence, sparse vocals and long instrumental tails remain usable',()=>{
 const value=candidate();for(const row of value.lyrics.lines){row.vocalTiming.end=row.timestamp+2;row.vocalTiming.segments.forEach((cue,index)=>{cue.start=row.timestamp+index;cue.end=cue.start+1;});}
 assert.equal(qualifyLyricTiming(value),value);assert.equal(timingQuality(value).usable,true);
 assert.equal(measuredVocalCoverage(value).complete,true);
 const tail={song:{duration:600},lyrics:{lines:[{text:'Invented first row',timestamp:1},{text:'Invented last row',timestamp:5}]}};
 assert.equal(qualifyLyricTiming(tail),tail);assert.equal(timingQuality(tail).usable,true);
});
test('cached responses reject bad timing but accept the repaired untimed source and valid neighbors',()=>{
 const value=candidate('468823329'),response={song:value.song,metadata:{source:'KugouAPI'},quality:{synced:true},lines:value.lyrics.lines.map(({text,...row})=>({...row,original:text}))};
 assert.equal(responseTimingNeedsRefresh(response),true);assert.equal(lyricResponseLifetimeMs(response),300000);
 for(const row of response.lines){row.timestamp=null;delete row.vocalTiming;}
 assert.equal(responseTimingNeedsRefresh(response),false);
 response.song.id='42';assert.equal(responseTimingNeedsRefresh(response),false);
});

function lrclib(tail=[99,105,110],{duration=100,requestDuration=100,sourceOnly=false}={}){
 const lines=[
  ...Array.from({length:8},(_,i)=>({text:`Invented verse line ${i+1}`,timestamp:(i+1)*10})),
  ...tail.map((timestamp,i)=>({text:sourceOnly?'[男]':`Invented closing line ${i+1}`,timestamp}))
 ];
 const song={id:42,title:'Song',artist:'Artist',album:'Album',duration,source:'lrclib'};
 const target={catalog_id:'123',title:song.title,artist:song.artist,album:song.album,duration:requestDuration};
 return {song,target,api:{name:'LRCAPI'},lyrics:cleanLyrics({source:'lrclib',songId:song.id,lines},{duration})};
}
test('two distinct performed overruns make even the earlier LRCLIB cues unusable',()=>{
 const value=lrclib([99,103.01,110]),result=qualifyLyricTiming(value);
 assert.equal(timingQuality(value).usable,false);
 assert.equal(timingQuality(value).coverage,9/11);
 assert.equal(result.timingCorrection.reason,'source_duration_overrun');
 assert.ok(result.lyrics.lines.every(row=>row.timestamp===null));
 assert.equal(qualifyLyricTiming(result),result);
 assert.deepEqual(result.lyrics.lyricStructure,value.lyrics.lyricStructure);
});
test('LRCLIB overrun needs both durations, two distinct gross cues and valid performed evidence',()=>{
 const malformed=lrclib();
 malformed.lyrics.lyricStructure.occurrences.at(-1).sourceIndex=999;
 const absent=lrclib();delete absent.lyrics.lyricStructure;
 const hidden=lrclib([99,105,110],{sourceOnly:true});
 assert.equal(hidden.lyrics.lyricStructure.sourceRows.length-hidden.lyrics.lines.length,3);
 for(const value of [
  lrclib([99,103,110]),lrclib([99,105,105]),lrclib([99,105,110],{duration:120,requestDuration:120}),
  lrclib([99,105,110],{requestDuration:112}),lrclib([99,105,110],{requestDuration:null}),
  lrclib([99,105,110],{duration:null}),hidden,malformed,absent,
  {...lrclib(),timingCorrection:{status:'replacement'}},
  {...lrclib(),timingCorrection:{basis:'recording_listening_review'}}
 ])assert.equal(qualifyLyricTiming(value),value);
});
test('both LRCLIB response labels recheck raw overruns only while playable timings remain',()=>{
 const value=lrclib();
 for(const source of ['lrclib','LRCAPI']){
  const response={song:value.song,metadata:{source,lyric_structure:value.lyrics.lyricStructure},quality:{synced:true},
   lines:value.lyrics.lines.map(({text,...line})=>({...line,original:text}))};
  assert.equal(responseTimingNeedsRefresh(response,value.target.duration),true);
  assert.equal(responseTimingNeedsRefresh(response,112),false);
  response.lines.forEach(line=>{line.timestamp=null;});
  assert.equal(responseTimingNeedsRefresh(response,value.target.duration),false);
 }
});
test('Apple still applies a known source fingerprint correction when its input overruns',async()=>{
 const value=lrclib(),response={id:77,trackName:value.song.title,artistName:value.song.artist,albumName:value.song.album,duration:100,
  syncedLyrics:'[00:10]A verified first line\n[00:30]A verified last line'};
 const source=cleanLyrics({lines:[{text:'A verified first line',timestamp:10},{text:'A verified last line',timestamp:30}]},{duration:100});
 const rules=[{id:'verified-fixture',catalog_id:'123',artists:[value.song.artist],title:value.song.title,
  album:value.song.album,duration:100,rejected:[timingFingerprint(value.lyrics)],replacementID:77,replacementFingerprint:timingFingerprint(source)}];
 const result=await applyTimingCorrection(value,value.target,{}, {rules,fetchJSONFn:async()=>response});
 assert.equal(result.timingCorrection.id,'verified-fixture');
 assert.equal(result.timingCorrection.status,'replacement');
 assert.deepEqual(result.lyrics.lines.map(line=>line.timestamp),[10,30]);
});
