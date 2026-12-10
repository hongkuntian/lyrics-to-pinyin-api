import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveProviderDialect,validProviderDialect,withProviderDialect,servedProviderDialect,providerDialectPair,readableProviderDialect} from '../../api/utils/provider-dialect.js';
import {analyzeLyricLanguage} from '../../api/utils/lyric-language.js';
import {qqLanguageObservations} from '../../api/utils/provider-language-evidence.js';
import {withLyricsDelivery} from '../../api/utils/lyrics-delivery.js';
import {streamResponse,frames} from '../helpers/stream-http.js';

// Code-council round 2 on the provider-dialect branch (S2-R5, O2-R1, O2-R2).
const observedAt='2026-12-09T00:00:00.000Z';
const rows=['合成第一行','合成第二行'];
const target={recordingProvider:'spotify',title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173,creditedArtistNames:['Hacken Lee'],creditedArtistsComplete:false};
const qqSong={source:'qq',id:'1829615',title:'红日 (粤语) (《他来自天堂》电视剧主题曲)',album:'红日',duration:287};
const qqDetail=labels=>({track_info:{id:1829615,language:1},...(labels?{info:{lan:{title:'歌曲语种',content:labels.map((value,i)=>({id:i,value}))}}}:{})});
const qqEvidence=labels=>({...qqLanguageObservations('1829615',labels===undefined?{track_info:{id:1829615}}:qqDetail(labels),{observedAt}),
 body:{track_role:'original_slot',field:'/data/lyric',format:'qrc'}});
function response({evidence=qqEvidence(['粤语']),lines=rows,padding}={}) {
 const details=analyzeLyricLanguage(lines,{providerEvidence:evidence,providerSource:{provider:'qq',id:'1829615'}});
 return {song:{id:'1829615',title:{original:qqSong.title}},lines:lines.map(original=>({original,romanized:original,timestamp:1})),
  metadata:{language_details:details,...(padding!==undefined?{padding}:{})},quality:{instrumental:false},song_details:{source:'qq',source_id:'1829615'}};
}
const estimated=(base=response())=>withProviderDialect(base,resolveProviderDialect(base,{song:qqSong,target}));
const dialect=value=>value?.metadata?.language_details?.provider_dialect;

// S2-R5: progressive readable frames.
const progressive=()=>({method:'POST',body:{options:{delivery:'progressive-v1'}}});
test('a published readable frame (a stale Library frame) carries an estimate only while it is valid for that frame',async()=>{
 const valid=estimated();
 // The same estimate beside other text (lines that changed since it was made).
 const otherText={...valid,lines:[...valid.lines,{original:'合成第三行',romanized:'',timestamp:2}]};
 // And beside another acquisition's evidence (a 其他 label).
 const otherEvidence=structuredClone(valid);otherEvidence.metadata.language_details.provider_evidence=response({evidence:qqEvidence(['其他'])}).metadata.language_details.provider_evidence;
 for(const [frame,kept] of [[valid,true],[otherText,false],[otherEvidence,false]]) {
  const handler=withLyricsDelivery(async(req,res)=>{req.lyricDelivery.publish(frame,{cache:'LIBRARY'});res.status(200).json({song:{id:'other'},lines:[]});});
  const res=streamResponse();await handler(progressive(),res);
  const [readable]=frames(res);
  assert.equal(readable.event,'readable');assert.equal(readable.cache,'LIBRARY');
  assert.deepEqual(dialect(readable.response),kept?dialect(valid):undefined);
  // Nothing else in the frame changes.
  assert.deepEqual(readable.response.lines,frame.lines);
  assert.deepEqual(readable.response.metadata.language_details.provider_evidence,frame.metadata.language_details.provider_evidence);
 }
});

test('a warm raw response (a cached answer, no early frame) carries an estimate only while it is valid for itself',async()=>{
 const valid=estimated();
 const otherText={...valid,lines:valid.lines.slice(1)};
 for(const [body,kept] of [[valid,true],[otherText,false]]) {
  const handler=withLyricsDelivery(async(req,res)=>{res.setHeader('X-Lyrics-Cache','MEMORY');res.status(200).json(structuredClone(body));});
  const res=streamResponse();await handler(progressive(),res);
  const [readable,complete]=frames(res);
  assert.deepEqual([readable.event,complete.event],['readable','complete']);
  assert.deepEqual(dialect(readable.response),kept?dialect(valid):undefined);
  assert.deepEqual(dialect(complete.response),kept?dialect(valid):undefined);
  // The same rule for an ordinary JSON reader.
  const plain=streamResponse();await handler({method:'POST',body:{options:{}}},plain);
  assert.deepEqual(dialect(plain.body),kept?dialect(valid):undefined);
 }
});

test('an estimate is valid only beside evidence that declares its label',()=>{
 const valid=estimated();
 assert.equal(validProviderDialect(dialect(valid),valid),true);
 assert.equal(readableProviderDialect(valid),valid);
 // A label-free evidence record whose hash was rewritten to match.
 const forged=structuredClone(valid),evidence=response({evidence:qqEvidence()}).metadata.language_details.provider_evidence;
 forged.metadata.language_details.provider_evidence={...evidence,semantic_sha256:dialect(valid).evidence_sha256};
 assert.equal(validProviderDialect(dialect(valid),forged),false);
});

// O2-R1: the request pointer's pair.
test('a pointer serves its own estimate and evidence pair over a label-free document of the same text, and nothing else',()=>{
 const labelFree=response({evidence:qqEvidence()});
 assert.deepEqual(labelFree.metadata.language_details.provider_evidence.observations,[]);
 const acquisition=estimated(),pair=providerDialectPair(acquisition);
 assert.equal(pair.providerEvidence.semantic_sha256,pair.providerDialect.evidence_sha256);
 const served=servedProviderDialect(labelFree,pair);
 assert.deepEqual(dialect(served),pair.providerDialect);
 assert.deepEqual(served.metadata.language_details.provider_evidence,pair.providerEvidence);
 assert.equal(labelFree.metadata.language_details.provider_evidence.observations.length,0,'the document is not changed');
 // Without a pair, or with a pair for other text or another source, the
 // document is served as it is.
 assert.equal(dialect(servedProviderDialect(labelFree,{})),undefined);
 const otherBody=structuredClone(pair);otherBody.providerEvidence.body.text_sha256='0'.repeat(64);
 assert.deepEqual(servedProviderDialect(labelFree,otherBody),labelFree);
 const otherSource=structuredClone(pair);otherSource.providerEvidence.source.id='4840993';
 assert.deepEqual(servedProviderDialect(labelFree,otherSource),labelFree);
 const otherLines={...labelFree,lines:labelFree.lines.slice(1)};
 assert.equal(dialect(servedProviderDialect(otherLines,pair)),undefined);
 // An estimate kept without its evidence still needs the document's own.
 assert.equal(dialect(servedProviderDialect(labelFree,{providerDialect:pair.providerDialect})),undefined);
 assert.deepEqual(dialect(servedProviderDialect(acquisition,{providerDialect:pair.providerDialect})),pair.providerDialect);
});

// O2-R2: the 160,000-byte limit.
const sized=bytes=>{
 // A response `bytes` long before the estimate is attached.
 const base=response({padding:''}),fill=bytes-Buffer.byteLength(JSON.stringify(base));
 return response({padding:'x'.repeat(fill)});
};
test('an estimate that would take a near-limit response over 160,000 bytes is withheld, at acquisition and on a pointer read',()=>{
 const estimate=resolveProviderDialect(response(),{song:qqSong,target});
 const room=Buffer.byteLength(JSON.stringify(estimated()))-Buffer.byteLength(JSON.stringify(response()));
 // Room for the estimate: attached, and the result is exactly at the limit.
 const fits=sized(160_000-room);
 assert.equal(Buffer.byteLength(JSON.stringify(fits)),160_000-room);
 const attached=withProviderDialect(fits,estimate);
 assert.deepEqual(dialect(attached),estimate);assert.equal(Buffer.byteLength(JSON.stringify(attached)),160_000);
 // One byte more: withheld, and the response stays at the limit
 // (makeDocument refuses only above it).
 const near=sized(160_000-room+1);
 assert.equal(withProviderDialect(near,estimate),near);
 // A pointer read of a near-limit label-free document: the pair (whose
 // evidence is larger than the label-free record) is withheld whole.
 const pair=providerDialectPair(estimated());
 const free=response({evidence:qqEvidence(),padding:''});
 const document=response({evidence:qqEvidence(),padding:'x'.repeat(160_000-Buffer.byteLength(JSON.stringify(free))-40)});
 assert.ok(Buffer.byteLength(JSON.stringify(document))<=160_000);
 const served=servedProviderDialect(document,pair);
 assert.equal(dialect(served),undefined);
 assert.deepEqual(served.metadata.language_details.provider_evidence,document.metadata.language_details.provider_evidence);
});
