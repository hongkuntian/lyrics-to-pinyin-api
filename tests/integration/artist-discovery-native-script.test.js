import test from 'node:test';
import assert from 'node:assert/strict';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createArtistIdentityResolver} from '../../api/utils/artist-identities.js';
import {createArtistDiscoveryResolver} from '../../api/utils/artist-discovery.js';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {claim} from '../helpers/artist-identities.js';
import {decryptQRC,encryptQRC} from '../../api/utils/vendor/qq-qrc-codec.js';
import {f,row,catalog,fails,isSmartbox} from '../helpers/qq-legacy-outage.js';

// 聽媽媽的話's shape (Spotify 4GKpv9f2Rqa9rThTJVivSM, App Remote, credit
// `Jay Chou`), reported 2026-12-13 as "The lyrics service is unavailable". With
// QQ's legacy search failing, QQ's Smartbox lists the 周杰伦 row only under the
// artist's Chinese name, so the request rests on the native-name continuation.
// Jay Chou's Wikidata labels (abridged) and QQ singer MID are observed values;
// title, album, duration and sung words are synthetic.
const artistID='2elBjNSdBE2Y3f0j1mjrql',singerMID='0025NhlN2yWrP4',title='测试之歌';
const recording={version:3,provider:'spotify',item_id:'4GKpv9f2Rqa9rThTJVivSM',metadata:{origin:'spotify',observation:'app_remote',
 artists_complete:false,title,artists:['Jay Chou'],artist_ids:[artistID],album:'Example',duration_ms:120000}};
// The fixture's word-timed QRC, titled and credited as QQ's row, with Han words.
const sheet=encryptQRC(decryptQRC(f.providerQRC).replace('[ti:Synthetic]',`[ti:${title}]`).replace('[ar:Test]','[ar:周杰伦]')
 .replace('First(0,500)','风起(0,500)').replace('Second(1000,500)','雨落(1000,500)'));
function fixture() {
 const entity={id:'Q238819',type:'item',lastrevid:2400000000,labels:{en:{value:'Jay Chou'},ja:{value:'ジェイ・チョウ'},'zh-hant':{value:'周杰倫'},
  'zh-hans':{value:'周杰伦'},ko:{value:'주걸륜'}},aliases:{},claims:{P1902:[claim(artistID)],P10410:[claim(singerMID)]}};
 const wikidata=async url=>new Response(JSON.stringify(new URL(url).hostname==='query.wikidata.org'
  ?{results:{bindings:[{spotify:{type:'literal',value:artistID},entity:{type:'uri',value:'http://www.wikidata.org/entity/Q238819'}}]}}
  :{entities:{Q238819:entity}}));
 const song=row(102066257,{songname:title,singer:[{id:4558,mid:singerMID,name:'周杰伦'}],hint:'周杰伦'});
 const qq=catalog({smartbox:key=>key.includes('周杰伦')?[song]:[],legacy:fails,sheets:{102066257:sheet}});
 const api=new QQMusicAPI(),search=api.searchSong.bind(api),lyrics=api.getLyrics.bind(api);
 api.searchSong=(artist,name,context)=>search(artist,name,{...context,fetchFn:qq.fetchFn});
 api.getLyrics=(value,context)=>lyrics(value,{...context,fetchFn:qq.fetchFn});
 const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],
  resolveArtistIdentitiesFn:createArtistIdentityResolver({fetchFn:wikidata}),
  resolveArtistDiscoveryFn:createArtistDiscoveryResolver({fetchFn:async()=>{throw new Error('MusicBrainz is not needed');},rateGate:async()=>{},appleCatalog:null}),
  logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
 return {service,qq};
}

test('the native-name continuation searches QQ under the Han name a Han title shares, not ジェイ・チョウ',async()=>{
 const {service,qq}=fixture(),res=createMockRes();
 await service(createMockReq({body:{recording,options:{refresh:true,lyric_sources_version:2}}}),res);
 assert.equal(res.statusCode,200,JSON.stringify(res.body));
 assert.equal(res.body.metadata.source,'QQMusicAPI');assert.equal(res.body.song.id,102066257);
 assert.equal(res.body.metadata.lyric_timing.source,'qq:102066257:qrc');
 assert.deepEqual(qq.calls.filter(isSmartbox).map(c=>c.url.searchParams.get('key')),[`${title} Jay Chou`,`${title} 周杰伦`]);
});
