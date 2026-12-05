import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {libraryDB,source} from '../helpers/library-db.js';
import {contextAnnotationService,publishEditorialAnnotations,reportAnnotation} from '../../api/utils/song-library/context-annotations.js';
import {generateContextAnnotations,validateAnnotation} from '../../api/utils/song-library/context-annotation-model.js';
import {createSongLibraryService} from '../../api/song-library.js';
import {TARGETS} from '../../api/utils/song-library/languages.js';

const wordplay={kind:'wordplay',certainty:'supported',text:'A play on the words in the lyric.',
  anchors:[{sourceID:'L0001',quote:'今天'}],sources:[]};

async function fixture(t) {
  const {db,store}=await libraryDB();
  t.after(()=>db.close());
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
  const output={...wordplay,kind:'allusion',certainty:'possible',sources:[{url:cited,role:'background',claim:'The idiom exists.'}]};
  let calls=0;
  const fetchFn=async(url,request)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(request.body);
    calls++;
    assert.equal(body.tools?.[0]?.type,calls===2?'web_search':undefined);
    const annotations=calls===2?[{type:'url_citation',url:cited,title:'Dictionary'}]:[];
    return {ok:true,json:async()=>({status:'completed',id:'test',output:[{type:'message',content:[{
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
  assert.deepEqual((await call({})).body.annotationResult.notes,[]);
  assert.equal(tasks.length,1);
});
