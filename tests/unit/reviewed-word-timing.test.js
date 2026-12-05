import assert from 'node:assert/strict';
import test from 'node:test';
import {parseYRC} from '../../api/utils/netease-yrc.js';
import {reviewedWordTimingFor,readReviewedNetEaseWordTiming} from '../../api/utils/reviewed-word-timing.js';

const request={catalog_id:'893291710',title:'愛如潮水',artist:'Jeff Chang',album:'永恆金曲 (典藏精選)',duration:272.640,storefront:'ca'};
const yrc='[1000,1000](1000,1000,0)甲\n[3000,1000](3000,1000,0)乙';
const detail={code:200,songs:[{id:28819834,name:'爱如潮水',dt:272506,originCoverType:1,
  ar:[{id:6454,name:'张信哲'}],al:{id:2902141,name:'永恒金曲 影音典藏精选'}}]};

test('review is scoped to the exact Apple recording and localized signatures',()=>{
  assert.equal(reviewedWordTimingFor(request)?.sourceID,'28819834');
  assert.equal(reviewedWordTimingFor({...request,storefront:'tw',artist:'張信哲'})?.sourceID,'28819834');
  for(const mutation of [{catalog_id:'431827867'},{album:'絕對收藏 張信哲'},{duration:270.640},{artist:'Jeff Chang & Guest'},{title:'愛如潮水 (Live)'}]){
    assert.equal(reviewedWordTimingFor({...request,...mutation}),null);
  }
});

test('read exact fresh provider detail and retain only the reviewed measured revision',async()=>{
  const reviewed={...reviewedWordTimingFor(request),revision:parseYRC(yrc,{songId:28819834,duration:272.506}).timingSource.revision};
  const read=({record=detail,yrcText=yrc,lrc=''}={})=>readReviewedNetEaseWordTiming(reviewed,{
    fetchJSONFn:async url=>url.includes('/song/detail?')?record:{code:200,yrc:{lyric:yrcText},lrc:{lyric:lrc}},
  });
  const result=await read();
  assert.equal(result.song.id,28819834);
  assert.equal(result.lyrics.lines[1].vocalTiming.segments[0].end,4);
  assert.equal(await read({yrcText:yrc.replace('(3000,1000,0)','(3000,900,0)')}),null);
  assert.equal(await read({lrc:'[ar:Different artist]'}),null);
  assert.equal(await read({record:{...detail,songs:[{...detail.songs[0],ar:[{id:1,name:'张信哲'}]}]}}),null);
  assert.equal(await read({record:{...detail,songs:[{...detail.songs[0],al:{...detail.songs[0].al,id:1}}]}}),null);
  assert.equal(await read({record:{...detail,songs:[{...detail.songs[0],originCoverType:2}]}}),null);
});
