import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {libraryDB,source} from '../helpers/library-db.js';
import {contextAnnotationService,publishEditorialAnnotations,reportAnnotation} from '../../api/utils/song-library/context-annotations.js';
import {generateContextAnnotations,validateAnnotation,validateAnnotationLanguage} from '../../api/utils/song-library/context-annotation-model.js';
import {createSongLibraryService} from '../../api/song-library.js';
import {validateSchema} from '../contracts/schema-validator.js';
import {TARGETS} from '../../api/utils/song-library/languages.js';

const wordplay={kind:'wordplay',certainty:'supported',text:'A play on the words in the lyric.',
  anchors:[{sourceID:'L0001',quote:'今天'}],sources:[]};

async function fixture(t) {
  const {db,store}=await libraryDB();
  t.after(()=>db.close());
  await db.exec(await readFile(new URL('../../db/041-prepared-editions.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../../db/044-context-annotations.sql',import.meta.url),'utf8'));
  const doc=await store.saveDocument({...source,id:'a'.repeat(64)});
  return {db:store.db,store,doc};
}

test('automatic preparation shares exact document and language, retains empty results and accepts every output language',async t=>{
  const {store,doc}=await fixture(t);
  const called=[];
  const service=contextAnnotationService(store,{apiKey:'test',selectionRevision:source.selectionRevision,
    generate:async(_,language)=>{called.push(language);return {notes:language==='en'?[wordplay]:[],audit:{tested:true}};}});
  await Promise.all([service.ensure(doc,'en'),service.ensure(doc,'en')]);
  const ready=await service.read(doc,'en');
  assert.equal(ready.state,'ready');
  assert.deepEqual(ready.notes[0].anchors,[{sourceID:'L0001',quote:'今天',lower:1,upper:3}]);
  assert.deepEqual(await service.read(doc,'en',ready.revisionID),{state:'unchanged',revisionID:ready.revisionID});
  for(const language of Object.keys(TARGETS).filter(target=>target!=='en')) {
    await service.ensure(doc,language);
    assert.deepEqual((await service.read(doc,language)).notes,[]);
    await service.ensure(doc,language);
  }
  assert.deepEqual(called,Object.keys(TARGETS));
});

test('editorial revision and exact historical report survive subsequent reads',async t=>{
  const {db,store,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',selectionRevision:source.selectionRevision,generate:async()=>({notes:[wordplay],audit:{}})});
  await service.ensure(doc,'en');
  const ready=await service.read(doc,'en');
  const replacement=await publishEditorialAnnotations(db,doc,'en',ready.revisionID,[]);
  assert.equal((await service.read(doc,'en')).revisionID,replacement);
  assert.deepEqual((await service.read(doc,'en')).notes,[]);
  await assert.rejects(publishEditorialAnnotations(db,doc,'en',ready.revisionID,[wordplay]),{code:'annotation_revision_changed'});
  const report=await reportAnnotation(db,'reader-a',doc,'en',ready.revisionID,ready.notes[0].id,'Please check');
  assert.deepEqual(await reportAnnotation(db,'reader-a',doc,'en',ready.revisionID,ready.notes[0].id,'Please check'),report);
  await assert.rejects(reportAnnotation(db,'reader-a',doc,'fr',ready.revisionID,ready.notes[0].id,'Please check'),{code:'invalid_annotation_report'});
});

test('checked evidence is bound to tool citations, exact spans and the kind of claim',async()=>{
  const cited='https://example.org/dictionary';
  const output={...wordplay,text:'Cette chanson évoque un récit célèbre que les lecteurs connaissent déjà.',kind:'allusion',certainty:'possible',sources:[{url:cited,role:'background',claim:'Ce passage figure dans le récit et en confirme les deux images principales.'}]};
  let calls=0;
  const fetchFn=async(url,request)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(request.body);
    calls++;
    assert.equal(body.tools?.[0]?.type,calls===2?'web_search':undefined);
    const annotations=calls===2?[{type:'url_citation',url:cited,title:'Dictionary'}]:[];
    return {ok:true,json:async()=>({status:'completed',id:'test',output:[...(calls===2?[{type:'web_search_call',status:'completed',action:{type:'search',sources:[{url:cited}]}}]:[]),{type:'message',content:[{
      type:'output_text',text:JSON.stringify({notes:[output]}),annotations}]}]})};
  };
  const result=await generateContextAnnotations(source,'fr',{apiKey:'test',fetchFn});
  assert.equal(result.notes[0].sources[0].title,'Dictionary');
  assert.throws(()=>validateAnnotation(source,[output],{verifiedURLs:new Map()}),/unretrieved_annotation_evidence/);
  assert.throws(()=>validateAnnotation(source,[{...output,certainty:'supported'}],{verifiedURLs:new Map([[cited,'Dictionary']])}),/missing_annotation_connection_evidence/);
  assert.throws(()=>validateAnnotation(source,[{...wordplay,anchors:[{sourceID:'L0001',quote:'false'}]}]),/invalid_annotation_anchor/);
});

test('HTTP read automatically schedules a missing language in the background and fences the source hash',async t=>{
  const {store,doc}=await fixture(t);
  const tasks=[];
  const route=createSongLibraryService({store,apiKey:'test',selectionRevision:source.selectionRevision,waitUntilFn(work){tasks.push(work);},
    annotationFactory:(db,options)=>contextAnnotationService(db,{...options,generate:async()=>({notes:[],audit:{}})})});
  const call=async overrides=>{
    const req={method:'POST',lyricaUser:{id:'reader-a'},body:{action:'annotations',documentID:doc.id,sourceHash:doc.sourceHash,language:'zh-Hant',...overrides}};
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){return {code:this.code,body};}};
    return route(req,res);
  };
  assert.equal((await call({sourceHash:'different'})).code,409);
  assert.equal((await call({})).body.annotationResult.state,'missing');
  await Promise.all(tasks);
  const ready=(await call({})).body.annotationResult;
  assert.deepEqual(ready.notes,[]);
  const contract=JSON.parse(await readFile(new URL('../../contracts/context-annotations.schema.json',import.meta.url),'utf8'));
  assert.deepEqual(validateSchema(contract,ready),[]);
  const {notes,...malformed}=ready;
  assert.ok(validateSchema(contract,malformed).length);
  assert.equal(tasks.length,1);
});

test('known target controls catch confident wrong-language and wrong-script text',()=>{
  const examples={en:'The expression brings back memories of one person who understood the singer perfectly.',
    fr:'Cette chanson évoque un récit célèbre que les lecteurs connaissent déjà.',
    es:'La expresión recuerda una antigua historia que se sigue contando en muchos lugares.',
    'zh-Hans':'这句话借用了一个广为流传的中国故事。','zh-Hant':'這句話借用了一個廣為流傳的中國故事。'};
  for(const [language,text] of Object.entries(examples))
    validateAnnotationLanguage([{...wordplay,text}],language);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:examples.en}],'fr'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:examples['zh-Hans']}],'zh-Hant'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:examples['zh-Hant']}],'zh-Hans'),/invalid_annotation_language/);
});

test('spend ceiling prevents dispatch and a worker with no queued work expires stale claims',async t=>{
  const {store,db,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',selectionRevision:source.selectionRevision,
    generate:async()=>assert.fail('provider should not be called')});
  await db.query('UPDATE library_settings SET emergency_daily_micros=1 WHERE id=1');
  await service.ensure(doc,'en');
  assert.equal((await service.read(doc,'en')).state,'queued');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM context_annotation_attempts')).rows[0].count,0);
  await db.query("UPDATE context_annotation_jobs SET state='running',started_at=now()-interval '7 minutes'");
  assert.equal((await service.drain()).expired,1);
  assert.equal((await service.read(doc,'en')).state,'unknown');
});

test('serving lyrics queues the requested language and rereads cost no new provider call',async t=>{
  const {store}=await fixture(t);
  const tasks=[],languages=[];
  const route=createSongLibraryService({store,apiKey:'test',selectionRevision:source.selectionRevision,
    loadLyrics:async()=>structuredClone(source.response),waitUntilFn(work){tasks.push(work);},
    annotationFactory:(db,options)=>contextAnnotationService(db,{...options,
      generate:async(_,language)=>{languages.push(language);return {notes:[],micros:490,audit:{}};}})});
  const call=async body=>{
    const req={method:'POST',lyricaUser:{id:'reader-a'},body};
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){return {code:this.code,body};}};
    return route(req,res);
  };
  const lyrics={action:'lyrics',recording:{catalog_id:'1234',artist:'Test artist',title:'Original test song',duration:12},annotationLanguage:'es'};
  const first=await call(lyrics);
  assert.equal(first.body.state,'ready');
  await Promise.all(tasks);
  assert.equal((await call(lyrics)).body.document.id,first.body.document.id);
  await Promise.all(tasks);
  assert.deepEqual(languages,['es']);
  const {id,sourceHash}=first.body.document;
  assert.equal((await call({action:'current',documentID:id,sourceHash})).body.state,'missing');
});

test('a disabled report writer cannot recreate detail after an account deletion',async t=>{
  const {db,doc}=await fixture(t);
  await db.query("UPDATE library_users SET disabled=true WHERE id='reader-a'");
  const revision=await publishEditorialAnnotations(db,doc,'en',null,[wordplay]);
  const published=(await db.query('SELECT content FROM context_annotation_revisions WHERE id=$1',[revision])).rows[0].content;
  await assert.rejects(reportAnnotation(db,'reader-a',doc,'en',revision,published[0].id,'Deleted user detail'),{code:'app_access_revoked'});
});

test('editorial publication wins an in-flight job and operator can withdraw a superseded note',async t=>{
  const {db,store,doc}=await fixture(t);
  let markStarted,finish;
  const started=new Promise(resolve=>{markStarted=resolve;});
  const hold=new Promise(resolve=>{finish=resolve;});
  const service=contextAnnotationService(store,{apiKey:'test',selectionRevision:source.selectionRevision,
    generate:async()=>{markStarted();await hold;return {notes:[wordplay],micros:500,audit:{}};}});
  const work=service.ensure(doc,'en');
  await started;
  const chosen=await publishEditorialAnnotations(db,doc,'en',null,[{...wordplay,text:'This editorial note deliberately replaces the automatic candidate.'}]);
  finish();
  await work;
  assert.equal((await service.read(doc,'en')).revisionID,chosen);
  await db.query('UPDATE lyric_documents SET superseded_by=id WHERE id=$1',[doc.id]);
  const withdrawal=await publishEditorialAnnotations(db,doc,'en',chosen,[]);
  assert.equal((await service.read(doc,'en')).revisionID,withdrawal);
  assert.deepEqual((await service.read(doc,'en')).notes,[]);
});
