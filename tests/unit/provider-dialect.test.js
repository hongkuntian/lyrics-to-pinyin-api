import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveProviderDialect,validProviderDialect,withProviderDialect,withoutProviderDialect,sourceTextHash,PROVIDER_DIALECT_VERSION} from '../../api/utils/provider-dialect.js';
import {analyzeLyricLanguage} from '../../api/utils/lyric-language.js';
import {qqLanguageObservations,kugouLanguageObservations,mergeLanguageObservations} from '../../api/utils/provider-language-evidence.js';
import {selectedTextHash} from '../../api/utils/song-library/selected-source.js';

const observedAt='2026-12-09T00:00:00.000Z';
const rows=['合成第一行','合成第二行'];
const target={recordingProvider:'spotify',title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173,creditedArtistNames:['Hacken Lee'],creditedArtistsComplete:false};
const qqSong={source:'qq',id:'1829615',title:'红日 (粤语) (《他来自天堂》电视剧主题曲)',album:'红日',duration:287};
const qqDetail=(labels,{language=1,id=1829615}={})=>({track_info:{id,language},...(labels?{info:{lan:{title:'歌曲语种',content:labels.map((value,i)=>({id:i,value}))}}}:{})});
function qqEvidence(labels,options) {
 return {...qqLanguageObservations('1829615',qqDetail(labels,options),{observedAt}),body:{track_role:'original_slot',field:'/data/lyric',format:'qrc'}};
}
function response({evidence=qqEvidence(['粤语']),source={provider:'qq',id:'1829615'},lines=rows,instrumental=false}={}) {
 const details=analyzeLyricLanguage(lines,{providerEvidence:evidence,providerSource:source});
 return {song:{id:source.id,title:{original:qqSong.title}},lines:lines.map(original=>({original,romanized:original,timestamp:1})),
  metadata:{language_details:details},quality:{instrumental},song_details:{source:source.provider,source_id:source.id}};
}

test('a QQ 粤语 or 国语 label on the selected same-album source gives yue or cmn',()=>{
 const yue=response(),value=resolveProviderDialect(yue,{song:qqSong,target});
 assert.deepEqual(value,{version:PROVIDER_DIALECT_VERSION,source:{provider:'qq',id:'1829615'},language:'yue',label:'粤语',
  evidence_sha256:yue.metadata.language_details.provider_evidence.semantic_sha256,text_sha256:selectedTextHash(rows)});
 assert.equal(validProviderDialect(value,yue),true);
 const cmn=response({evidence:qqEvidence(['国语'])});
 assert.equal(resolveProviderDialect(cmn,{song:{...qqSong,title:'红日'},target:{...target,title:'紅日'}}).language,'cmn');
 // provider-language-evidence-1 itself is unchanged.
 assert.equal(yue.metadata.language_details.provider_evidence.decision.status,'unspecific');
});

test('broad, empty, unknown, enum-only or mixed labels give no estimate',()=>{
 for(const labels of [['纯音乐'],['其他'],['伴奏'],[''],['闽南语'],['日语'],['国语','粤语'],['粤语','其他'],null])
  assert.equal(resolveProviderDialect(response({evidence:qqEvidence(labels)}),{song:qqSong,target}),null,JSON.stringify(labels));
 // Only QQ's numeric track enum (no 歌曲语种 category) is never read.
 assert.equal(resolveProviderDialect(response({evidence:qqEvidence(null,{language:1})}),{song:qqSong,target}),null);
});

test('the estimate needs the final selected source, its original body and non-instrumental lyrics',()=>{
 const base=response();
 assert.equal(resolveProviderDialect(base,{song:{...qqSong,id:'1829616'},target}),null);
 assert.equal(resolveProviderDialect({...base,song_details:{source:'qq',source_id:'4840993'}},{song:qqSong,target}),null);
 assert.equal(resolveProviderDialect(response({source:{provider:'qq',id:'4840993'}}),{song:qqSong,target}),null);
 const translated=response({evidence:{...qqEvidence(['粤语']),body:{track_role:'translated',field:'/data/lyric',format:'qrc'}}});
 assert.equal(resolveProviderDialect(translated,{song:qqSong,target}),null);
 assert.equal(resolveProviderDialect(response({instrumental:true}),{song:qqSong,target}),null);
});

test('QQ needs the request album; Kugou rows, which carry no album, give none',()=>{
 assert.equal(resolveProviderDialect(response(),{song:{...qqSong,album:'Your Uncle\'s Favourite KTV Songs'},target}),null);
 assert.equal(resolveProviderDialect(response(),{song:{...qqSong,album:undefined},target}),null);
 const kugou=mergeLanguageObservations(kugouLanguageObservations('864485828',{id:'864485828',language:'粤语'},0,{observedAt}),undefined);
 const kugouResponse=response({evidence:{...kugou,body:{track_role:'original_slot',field:'/content',format:'krc'}},source:{provider:'kugou',id:'864485828'}});
 const kugouSong={source:'kugou',id:'864485828',title:'红日',duration:291.134};
 assert.equal(kugouResponse.metadata.language_details.provider_evidence.decision.status,'unspecific');
 assert.equal(resolveProviderDialect(kugouResponse,{song:kugouSong,target}),null);
 assert.equal(resolveProviderDialect(kugouResponse,{song:{...kugouSong,album:'紅日'},target}).language,'yue');
 // Two Kugou records for one ID that disagree carry two labels: none.
 const split=mergeLanguageObservations(kugouLanguageObservations('864485828',{id:'864485828',language:'粤语'},0,{observedAt}),
  kugouLanguageObservations('864485828',{id:'864485828',language:'国语'},1,{observedAt}));
 assert.equal(resolveProviderDialect(response({evidence:{...split,body:{track_role:'original_slot',field:'/content',format:'krc'}},source:{provider:'kugou',id:'864485828'}}),
  {song:{...kugouSong,album:'紅日'},target}),null);
});

test('a Mandarin or Cantonese title marker must agree with the label',()=>{
 assert.equal(resolveProviderDialect(response({evidence:qqEvidence(['国语'])}),{song:qqSong,target}),null);
 assert.equal(resolveProviderDialect(response(),{song:{...qqSong,title:'红日'},target:{...target,title:'紅日 (國語)'}}),null);
 assert.equal(resolveProviderDialect(response({evidence:qqEvidence(['国语'])}),{song:{...qqSong,title:'红日'},target:{...target,title:'紅日 - 國語版'}}).language,'cmn');
 assert.equal(resolveProviderDialect(response({evidence:qqEvidence(['国语'])}),{song:{...qqSong,title:'红日'},target:{...target,title:'紅日 (國)'}}).language,'cmn');
});

test('the text hash is selected-source-text-1 over the full ordered lines and binds the estimate',()=>{
 // Golden vector shared with the app (SelectedLyricsSource.textHash).
 assert.equal(sourceTextHash(['紅日','','a:b']),selectedTextHash(['紅日','','a:b']));
 assert.equal(sourceTextHash(['紅日','','a:b']),'0120363ca92ea2a67d9a7aa346fae1ccd96b73da524de85372185ac39472c6c4');
 const value=resolveProviderDialect(response(),{song:qqSong,target});
 assert.equal(validProviderDialect(value,response({lines:[...rows,'合成第三行']})),false);
 assert.equal(validProviderDialect({...value,version:'provider-dialect-2'},response()),false);
 assert.equal(validProviderDialect({...value,language:'cmn'},response()),false);
 assert.equal(validProviderDialect({...value,source:{provider:'qq',id:'4840993'}},response()),false);
 assert.equal(validProviderDialect({...value,extra:true},response()),false);
});

test('attaching copies the response; detaching restores the document shape',()=>{
 const original=response(),value=resolveProviderDialect(original,{song:qqSong,target});
 const attached=withProviderDialect(original,value);
 assert.notEqual(attached,original);assert.equal(original.metadata.language_details.provider_dialect,undefined);
 assert.deepEqual(attached.metadata.language_details.provider_dialect,value);
 assert.equal(withProviderDialect(original,null),original);
 const {response:plain,dialect}=withoutProviderDialect(attached);
 assert.deepEqual(dialect,value);assert.deepEqual(plain,original);
 // An estimate that would cross the durable response limit is left out.
 const large={...original,padding:'x'.repeat(160_000)};
 assert.equal(withProviderDialect(large,value),large);
});

// S-R6: the label gate is strict normalized album equality. Recording
// admission (sameIdentityAlbum) may treat a live release label or a theme
// single's soundtrack album as the same album; the estimate does not.
test('an estimate needs exactly the request album: a live or soundtrack release label of it gives none',()=>{
 const live={...qqSong,title:'红日 (Live)',album:'红日 (Live)'},liveTarget={...target,title:'紅日 (Live)',album:'紅日'};
 assert.equal(resolveProviderDialect(response(),{song:live,target:liveTarget}),null);
 assert.equal(resolveProviderDialect(response(),{song:{...live,album:'红日'},target:liveTarget}).language,'yue');
 // Script and release-suffix normalization still apply: 红日 is 紅日, `- Single` is the album.
 assert.equal(resolveProviderDialect(response(),{song:qqSong,target:{...target,album:'紅日 - Single'}}).language,'yue');
 assert.equal(resolveProviderDialect(response(),{song:{...qqSong,album:'  '},target:{...target,album:'  '}}),null);
});

// S-R2 / O-R2: an estimate is valid only beside the provider evidence it was
// derived from.
test('an estimate is valid only with the provider evidence it was derived from',()=>{
 const yue=response(),value=resolveProviderDialect(yue,{song:qqSong,target});
 assert.equal(validProviderDialect(value,yue),true);
 // The same source and text, but a refresh's evidence (another label) beside it.
 const relabelled=response({evidence:qqEvidence(['其他'])});
 assert.equal(selectedTextHash(relabelled.lines.map(l=>l.original)),value.text_sha256);
 assert.notEqual(relabelled.metadata.language_details.provider_evidence.semantic_sha256,value.evidence_sha256);
 assert.equal(validProviderDialect(value,relabelled),false);
 const missing=structuredClone(yue);delete missing.metadata.language_details.provider_evidence;
 assert.equal(validProviderDialect(value,missing),false);
});
