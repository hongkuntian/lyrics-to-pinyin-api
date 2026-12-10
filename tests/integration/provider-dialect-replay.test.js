import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {createSongLibraryHandler,lyricLoader} from '../../api/song-library.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {libraryDB} from '../helpers/library-db.js';
import {replay,qqReplay,hackenLeeIdentity,wait} from '../helpers/provider-dialect-replay.js';
import {selectedTextHash} from '../../api/utils/song-library/selected-source.js';
import {validProviderDialect} from '../../api/utils/provider-dialect.js';
import {streamResponse,frames} from '../helpers/stream-http.js';

// The real Default (App Remote) observation of Hacken Lee's 紅日: one
// incomplete artist credit with its Spotify artist ID, no ISRC.
const recording=replay.hongri.recording;
const lrclibRows=['合成甲行','合成乙行','合成丙行','合成丁行','合成戊行','合成己行'];
// LRCLIB serves a line-timed sheet with no language declaration.
function lrclib({delayMs=0}={}) {
 return {name:'LRCAPI',searchSong:async(artist,title,context)=>{await wait(delayMs,context.signal);
  return {id:'9217531',source:'lrclib',title:'紅日',artist:'Hacken Lee',creditedArtistNames:['Hacken Lee'],album:'紅日',duration:287};},
 getLyrics:async()=>({lines:lrclibRows.map((text,i)=>({text,timestamp:10+i*40})),partial:false})};
}
function service({qq={},lrc={},cache}={}) {
 const source=qqReplay(replay.hongri,qq),published=[];
 const deps={redis:cache?{}:null,getCachedFn:async(_,key)=>cache?.get(key)??null,setCachedFn:async(_,key,value)=>{cache?.set(key,structuredClone(value));},
  waitUntilFn:promise=>promise,getAvailableAPIsFn:()=>[source.api,lrclib(lrc)],resolveArtistIdentitiesFn:hackenLeeIdentity(),
  resolveArtistDiscoveryFn:async()=>null,detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})}),
  hedgeDelayMs:0,providerTimeoutMs:1500,logger:{info(){},error(){}}};
 const handler=createSpotifyLyricsService(deps);
 const call=async(options={lyric_sources_version:2})=>{
  const controller=new AbortController(),res=createMockRes(),req=createMockReq({body:{recording,options}});
  req.lyricDelivery={signal:controller.signal,acquisitionID:'fixture',deadlineAtMS:Date.now()+16000,own:promise=>promise,
   publish:response=>published.push(structuredClone(response))};
  await handler(req,res);return res;
 };
 return {call,published,calls:source.calls,handler};
}
const dialect=body=>body.metadata.language_details.provider_dialect;
function assertQQCantonese(body) {
 assert.equal(body.song_details.source,'qq');assert.equal(body.song_details.source_id,'1829615');
 assert.equal(body.song.title.original,'红日 (粤语) (《他来自天堂》电视剧主题曲)');
 assert.deepEqual(body.lines.map(line=>line.original),replay.syntheticRows);
 const value=dialect(body);
 assert.deepEqual(value,{version:'provider-dialect-1',source:{provider:'qq',id:'1829615'},language:'yue',label:'粤语',
  evidence_sha256:body.metadata.language_details.provider_evidence.semantic_sha256,text_sha256:selectedTextHash(body.lines.map(line=>line.original))});
 // provider-language-evidence-1 is unchanged: 粤语 stays an unknown label.
 assert.equal(body.metadata.language_details.provider_evidence.decision.status,'unspecific');
}

test('紅日 App Remote: QQ 1829615 is selected with a Cantonese estimate when its measured sheet arrives first',async()=>{
 const {call,published,calls}=service({lrc:{delayMs:400}});
 const res=await call();
 assert.equal(res.statusCode,200,JSON.stringify(res.body));
 assertQQCantonese(res.body);
 // QQ's unchanged full-title search selects nothing; the one recovery search
 // leaves out the dash theme description.
 assert.deepEqual(calls.filter(c=>!c.payload).map(c=>c.url.searchParams.get('key')??c.url.searchParams.get('w')),
  ['红日 - 电视剧「他来自天堂」主题曲 Hacken Lee','Hacken Lee 红日 - 电视剧「他来自天堂」主题曲','红日 Hacken Lee','Hacken Lee 红日']);
 // B3: one album track-list read, before selection.
 assert.equal(calls.filter(c=>Object.values(c.payload??{}).some(e=>e?.method==='GetAlbumSongList')).length,1);
 // B4: an early-published response never carries the estimate.
 assert.ok(published.length>=1);
 assert.ok(published.every(response=>response.metadata.language_details.provider_dialect===undefined));
});

test('紅日 App Remote: a line-timed LRCLIB sheet arriving first still yields QQ 1829615 with a Cantonese estimate',async()=>{
 const {call,published}=service({qq:{delayMs:150}});
 const res=await call();
 assert.equal(res.statusCode,200,JSON.stringify(res.body));
 assertQQCantonese(res.body);
 assert.ok(published.some(response=>response.song_details.source==='lrclib'));
 assert.ok(published.every(response=>response.metadata.language_details.provider_dialect===undefined));
});

test('紅日 App Remote: a QQ timeout leaves the readable LRCLIB sheet and no estimate',async()=>{
 const {call,calls}=service({qq:{hang:true}});
 const res=await call();
 assert.equal(res.statusCode,200,JSON.stringify(res.body));
 // QQ was asked for the unchanged title and timed out; nothing else answered for it.
 assert.equal(calls.find(c=>c.url.pathname.endsWith('smartbox_new.fcg'))?.url.searchParams.get('key'),'红日 - 电视剧「他来自天堂」主题曲 Hacken Lee');
 assert.equal(res.body.song_details.source,'lrclib');
 assert.deepEqual(res.body.lines.map(line=>line.original),lrclibRows);
 assert.equal(dialect(res.body),undefined);
});

test('the estimate survives the shared response cache replay',async()=>{
 const cache=new Map(),first=service({lrc:{delayMs:400},cache});
 const fresh=await first.call();assertQQCantonese(fresh.body);
 assert.ok([...cache.keys()].some(key=>key.includes(':provider-dialect-1:')));
 const second=service({qq:{hang:true},cache});
 const replayed=await second.call();
 assert.equal(replayed.headers['X-Lyrics-Cache'],'REDIS');
 assertQQCantonese(replayed.body);
});

test('the Shared Library keeps the estimate on its request pointer, never in the immutable document',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const acquisition={qq:{},lrc:{delayMs:400}};
 const source=()=>service(acquisition).handler;
 const handler=createSongLibraryHandler({store,loadLyrics:(value,options)=>lyricLoader(source())(value,options),
  authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
 const call=async body=>{const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;};
 const saved=await call({action:'lyrics',recording,lyric_sources_version:2});
 assert.equal(saved.statusCode,200,JSON.stringify(saved.body));
 assertQQCantonese(saved.body.document.response);
 const row=(await db.query('SELECT response FROM lyric_documents WHERE id=$1',[saved.body.document.id])).rows[0];
 assert.equal(row.response.metadata.language_details.provider_dialect,undefined);
 assert.ok(row.response.metadata.language_details.provider_evidence);
 const pointer=(await db.query('SELECT request_evidence FROM lyric_requests WHERE document_id=$1',[saved.body.document.id])).rows[0];
 assert.deepEqual(pointer.request_evidence.providerDialect,dialect(saved.body.document.response));
 // Warm library: a reopen reads the pointer, not the provider.
 const reopened=await call({action:'lyrics',recording,lyric_sources_version:2});
 assert.equal(reopened.body.document.id,saved.body.document.id);
 assertQQCantonese(reopened.body.document.response);
 // A same-document refresh whose QQ label is now broad withdraws the estimate.
 acquisition.qq={detail:value=>({...value,info:{lan:{title:'歌曲语种',content:[{id:7,value:'其他'}]}}})};
 const withdrawn=await call({action:'lyrics',recording,lyric_sources_version:2,refresh:true});
 assert.equal(withdrawn.statusCode,200,JSON.stringify(withdrawn.body));
 assert.equal(withdrawn.body.document.id,saved.body.document.id);
 assert.equal(dialect(withdrawn.body.document.response),undefined);
 assert.equal((await call({action:'lyrics',recording,lyric_sources_version:2})).body.document.response.metadata.language_details.provider_dialect,undefined);
 // And a later same-document refresh adds it back.
 acquisition.qq={};
 const restored=await call({action:'lyrics',recording,lyric_sources_version:2,refresh:true});
 assert.equal(restored.body.document.id,saved.body.document.id);
 assertQQCantonese(restored.body.document.response);
 // A pointer estimate whose text no longer matches the document is never served.
 await db.query(`UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{providerDialect,text_sha256}','"${'0'.repeat(64)}"') WHERE document_id=$1`,[saved.body.document.id]);
 assert.equal(dialect((await call({action:'lyrics',recording,lyric_sources_version:2})).body.document.response),undefined);
});

// S-R2 / O-R2 / O-R4. The immutable document keeps the provider evidence of
// its first acquisition; a same-document refresh may observe another label.
// The served estimate is always the one derived from the served evidence.
const label=value=>({detail:detail=>({...detail,info:{lan:{title:'歌曲语种',content:[{id:146,value}]}}}),});
function consistentEstimate(response) {
 const value=dialect(response),evidence=response.metadata.language_details.provider_evidence;
 if(!value)return true;
 return value.evidence_sha256===evidence.semantic_sha256&&evidence.observations.some(o=>o.raw?.value===value.label);
}
async function libraryFixture(t) {
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const acquisition={qq:{},lrc:{delayMs:400}};
 const handler=createSongLibraryHandler({store,loadLyrics:(value,options)=>lyricLoader(service(acquisition).handler)(value,options),
  authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
 const call=async body=>{const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;};
 const read=(options={})=>call({action:'lyrics',recording,lyric_sources_version:2,...options});
 const stream=async(options={})=>{const res=streamResponse();await handler(createMockReq({body:{action:'lyrics',recording,lyric_sources_version:2,delivery:'progressive-v1',...options},
  headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return frames(res);};
 return {db,store,acquisition,read,stream};
}
test('a same-document refresh that changes the label serves the new label\'s estimate only beside that label\'s evidence',async t=>{
 const {db,acquisition,read}=await libraryFixture(t);
 // First acquisition: QQ says 其他, so no estimate.
 acquisition.qq=label('其他');
 const first=await read();assert.equal(first.statusCode,200,JSON.stringify(first.body));
 assert.equal(dialect(first.body.document.response),undefined);
 // Refresh: QQ now says 粤语. The document is the same and keeps its first
 // acquisition's 其他 evidence; the pointer serves its own pair, so the yue
 // estimate comes with the 粤语 evidence it was derived from (O2-R1), never
 // beside 其他 (S-R2).
 acquisition.qq=label('粤语');
 const refreshed=await read({refresh:true});
 assert.equal(refreshed.body.document.id,first.body.document.id);
 assert.ok(consistentEstimate(refreshed.body.document.response),JSON.stringify(dialect(refreshed.body.document.response)));
 assertQQCantonese(refreshed.body.document.response);
 const stored=(await db.query('SELECT response FROM lyric_documents WHERE id=$1',[first.body.document.id])).rows[0].response;
 assert.deepEqual(stored.metadata.language_details.provider_evidence.observations.map(o=>o.raw?.value).filter(Boolean),['其他']);
 const reread=await read();
 assert.ok(consistentEstimate(reread.body.document.response));assertQQCantonese(reread.body.document.response);
});

// O2-R1: documents saved on main from QQ legacy rows hold label-free
// provider_evidence (no detail was read), and the document ID ignores
// evidence, so a refresh lands on the same immutable document.
const labelFree={detail:detail=>{const {info,...rest}=detail;const {language,...track}=rest.track_info;return {...rest,track_info:track};}};
test('a label-free Library document gains the estimate on a refresh that reads a 粤语 detail, and later reads keep the pair',async t=>{
 const {db,acquisition,read}=await libraryFixture(t);
 acquisition.qq=labelFree;
 const first=await read();assert.equal(first.statusCode,200,JSON.stringify(first.body));
 const id=first.body.document.id,own=first.body.document.response.metadata.language_details.provider_evidence;
 assert.deepEqual(own.observations,[]);assert.equal(own.decision.status,'absent');
 assert.equal(dialect(first.body.document.response),undefined);
 // A refresh reads QQ's real 粤语 detail.
 acquisition.qq={};
 const refreshed=await read({refresh:true});
 assert.equal(refreshed.statusCode,200,JSON.stringify(refreshed.body));
 assert.equal(refreshed.body.document.id,id);
 assertQQCantonese(refreshed.body.document.response);
 const served=refreshed.body.document.response.metadata.language_details.provider_evidence;
 assert.deepEqual(served.observations.map(o=>String(o.raw?.value??o.raw)).sort(),['1','粤语']);
 // The evidence body (slot, text hash, scripts) is the document's own.
 assert.deepEqual(served.body,own.body);
 // The immutable document is unchanged; the pair lives on the pointer.
 const stored=(await db.query('SELECT response FROM lyric_documents WHERE id=$1',[id])).rows[0].response;
 assert.deepEqual(stored.metadata.language_details.provider_evidence.observations,[]);
 const pointer=(await db.query('SELECT request_evidence FROM lyric_requests WHERE document_id=$1',[id])).rows[0].request_evidence;
 assert.deepEqual(pointer.providerDialect,dialect(refreshed.body.document.response));
 assert.equal(pointer.providerEvidence.semantic_sha256,pointer.providerDialect.evidence_sha256);
 // A later read without new evidence keeps the pair.
 const reread=await read();
 assert.equal(reread.body.document.id,id);
 assertQQCantonese(reread.body.document.response);
 assert.deepEqual(reread.body.document.response.metadata.language_details.provider_evidence,served);
 // A pair whose evidence names other analysed text is never served.
 await db.query(`UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{providerEvidence,body,text_sha256}','"${'0'.repeat(64)}"') WHERE document_id=$1`,[id]);
 const mismatched=await read();
 assert.equal(dialect(mismatched.body.document.response),undefined);
 assert.deepEqual(mismatched.body.document.response.metadata.language_details.provider_evidence.observations,[]);
});
test('a direct 粤语 → 国语 relabel of the same document serves a consistent estimate or none',async t=>{
 const {acquisition,read}=await libraryFixture(t);
 const first=await read();assertQQCantonese(first.body.document.response);
 acquisition.qq=label('国语');
 const refreshed=await read({refresh:true});
 assert.equal(refreshed.body.document.id,first.body.document.id);
 assert.ok(consistentEstimate(refreshed.body.document.response));
 assert.notEqual(dialect(refreshed.body.document.response)?.language,'yue');
 assert.ok(consistentEstimate((await read()).body.document.response));
});
test('the pointer-only estimate save needs the lookup lease, keeps the pointer age and stores only an estimate valid for the document',async t=>{
 const {db,store,read}=await libraryFixture(t);
 const saved=(await read()).body.document,value=dialect(saved.response);assertQQCantonese(saved.response);
 const key=saved.recordingBinding.requestHash;
 const doc=await store.documentForRequest(key,saved.selectionRevision??saved.response.metadata.selection_revision);
 assert.ok(doc,'the request pointer');
 await db.query(`UPDATE lyric_requests SET request_evidence=request_evidence-'providerDialect',checked_at=now()-interval '1 hour' WHERE request_key=$1`,[key]);
 const before=(await db.query('SELECT checked_at,request_evidence FROM lyric_requests WHERE request_key=$1',[key])).rows[0];
 const withEstimate={...doc,requestKey:key,requestEvidence:{...before.request_evidence,providerDialect:value}};
 await assert.rejects(store.saveProviderDialect(withEstimate,{lookupOwner:'00000000-0000-4000-8000-000000000000'}),{code:'lookup_superseded'});
 const owner=await store.claimLookup(key,doc.selectionRevision);
 try {
  const added=await store.saveProviderDialect(withEstimate,{lookupOwner:owner});
  assert.deepEqual(dialect(added.response),value);
  const after=(await db.query('SELECT checked_at,request_evidence FROM lyric_requests WHERE request_key=$1',[key])).rows[0];
  assert.equal(new Date(after.checked_at).getTime(),new Date(before.checked_at).getTime());
  assert.deepEqual(after.request_evidence,{...before.request_evidence,providerDialect:value});
  // An estimate for other text is withdrawn, not stored.
  const stale=await store.saveProviderDialect({...withEstimate,requestEvidence:{...withEstimate.requestEvidence,providerDialect:{...value,text_sha256:'0'.repeat(64)}}},{lookupOwner:owner});
  assert.equal(dialect(stale.response),undefined);
  assert.equal((await db.query('SELECT request_evidence FROM lyric_requests WHERE request_key=$1',[key])).rows[0].request_evidence.providerDialect,undefined);
 }finally{await store.releaseLookup(key,doc.selectionRevision,owner);}
});

// S2-R5: progressive readable frames on the two cache paths. Every readable
// frame's estimate is valid for that frame's own source, evidence and text;
// the final frame decides.
const validForFrame=response=>dialect(response)===undefined||validProviderDialect(dialect(response),response);
test('a stale Library frame carries the pointer\'s estimate only as valid for itself, and the refresh\'s final frame decides',async t=>{
 const {db,acquisition,read,stream}=await libraryFixture(t);
 const saved=await read();assertQQCantonese(saved.body.document.response);
 await db.query(`UPDATE lyric_requests SET checked_at=now()-interval '20 years' WHERE document_id=$1`,[saved.body.document.id]);
 acquisition.qq=label('其他');
 const sent=await stream();
 const library=sent.find(frame=>frame.event==='readable'&&frame.cache==='LIBRARY');
 assert.ok(library,JSON.stringify(sent.map(frame=>[frame.event,frame.cache])));
 assert.ok(sent.filter(frame=>frame.event==='readable').every(frame=>validForFrame(frame.response)));
 assertQQCantonese(library.response);
 const complete=sent.at(-1);assert.equal(complete.event,'complete');
 assert.equal(complete.document.id,saved.body.document.id);
 assert.equal(dialect(complete.document.response),undefined);
});
test('a warm Spotify cache answer\'s readable and complete frames carry the estimate valid for themselves',async()=>{
 const cache=new Map();
 const fresh=await service({lrc:{delayMs:400},cache}).call();assertQQCantonese(fresh.body);
 const warm=service({qq:{hang:true},cache});
 const res=streamResponse();
 await warm.handler(createMockReq({body:{recording,options:{lyric_sources_version:2,delivery:'progressive-v1'}}}),res);
 const sent=frames(res);
 assert.deepEqual(sent.map(frame=>frame.event),['readable','complete']);
 assert.equal(sent[1].cache,'REDIS');
 for(const frame of sent){assert.ok(validForFrame(frame.response));assertQQCantonese(frame.response);}
});
