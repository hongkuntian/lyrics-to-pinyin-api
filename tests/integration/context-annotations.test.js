import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {libraryDB,source} from '../helpers/library-db.js';
import {contextAnnotationService,publishEditorialAnnotations,reportAnnotation,requeueAnnotation,settleUnknownAnnotationSpend} from '../../api/utils/song-library/context-annotations.js';
import {generateContextAnnotations,validateAnnotation,validateAnnotationLanguage} from '../../api/utils/song-library/context-annotation-model.js';
import {createSongLibraryService} from '../../api/song-library.js';
import {createReviewReportsHandler} from '../../api/review-reports.js';
import {validateSchema} from '../contracts/schema-validator.js';
import {migrateLibrary} from '../../scripts/library-migrations.js';
import {SongLibraryStore} from '../../api/utils/song-library/store.js';
import {replayMembershipRoleGrants} from '../../scripts/membership-role-grants.js';
import {TARGETS} from '../../api/utils/song-library/languages.js';

const textFor={en:'The expression brings back memories of one person who understood the singer perfectly.',
  fr:'Cette chanson évoque un récit célèbre que les lecteurs connaissent déjà.',
  es:'La expresión recuerda una antigua historia que se sigue contando en muchos lugares.',
  'zh-Hans':'这句话借用了一个广为流传的中国故事。','zh-Hant':'這句話借用了一個廣為流傳的中國故事。'};

const wordplay={kind:'wordplay',certainty:'supported',text:'A play on the words in the lyric.',
  anchors:[{sourceID:'L0001',quote:'今天'}],sources:[]};

const limits={enabled:true,daily:100,monthly:2000};
const publishEmpty=async()=>({notes:[],micros:490,audit:{}});
const request=async(service,doc,language,knownRevision,user='reader-a')=>
  (await service.request(doc,language,user,knownRevision)).result;
const prepare=async(service,doc,language,user='reader-a')=>{
  const {dispatch}=await service.request(doc,language,user);
  if(dispatch)await service.run(dispatch,doc);
};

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
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async(_,language)=>{called.push(language);return {notes:language==='en'?[wordplay]:[{...wordplay,text:textFor[language]}],micros:490,audit:{tested:true}};}});
  await Promise.all([prepare(service,doc,'en'),prepare(service,doc,'en')]);
  const ready=await request(service,doc,'en');
  assert.equal(ready.state,'ready');
  assert.deepEqual(ready.notes[0].anchors,[{sourceID:'L0001',quote:'今天',lower:1,upper:3}]);
  assert.deepEqual(await request(service,doc,'en',ready.revisionID),{state:'unchanged',revisionID:ready.revisionID});
  for(const language of Object.keys(TARGETS).filter(target=>target!=='en')) {
    await prepare(service,doc,language);
    assert.equal((await request(service,doc,language)).notes[0].text,textFor[language]);
    await prepare(service,doc,language);
  }
  assert.deepEqual(called,Object.keys(TARGETS));
});

test('editorial revision and exact historical report survive subsequent reads',async t=>{
  const {db,store,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,generate:async()=>({notes:[wordplay],micros:490,audit:{}})});
  await prepare(service,doc,'en');
  const ready=await request(service,doc,'en');
  const replacement=await publishEditorialAnnotations(db,doc,'en',ready.revisionID,[]);
  assert.equal((await request(service,doc,'en')).revisionID,replacement);
  assert.deepEqual((await request(service,doc,'en')).notes,[]);
  await assert.rejects(publishEditorialAnnotations(db,doc,'en',ready.revisionID,[wordplay]),{code:'annotation_revision_changed'});
  const detail='請'.repeat(2000);
  const report=await reportAnnotation(db,'reader-a',doc,'en',ready.revisionID,ready.notes[0].id,detail);
  assert.deepEqual(await reportAnnotation(db,'reader-a',doc,'en',ready.revisionID,ready.notes[0].id,detail),report);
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
    const annotations=[];
    return new Response(JSON.stringify({status:'completed',id:'test',model:body.model,service_tier:'default',usage:{input_tokens:10,output_tokens:10},output:[...(calls===2?[{type:'web_search_call',status:'completed',action:{type:'search',sources:[{type:'url',url:cited+'/?utm_source=openai#section'}]}}]:[]),{type:'message',content:[{
      type:'output_text',text:JSON.stringify({notes:calls===2?[{...output,anchors:[{sourceID:'L0001',quote:'missing'}]},output]:[output]}),annotations}]}]}));
  };
  const result=await generateContextAnnotations(source,'fr',{apiKey:'test',fetchFn});
  assert.equal(result.notes[0].sources[0].title,'example.org');
  assert.deepEqual(result.audit.drops,['invalid_annotation_anchor']);
  assert.equal(result.notes[0].sources[0].url,cited);
  assert.throws(()=>validateAnnotation(source,[output],{verifiedURLs:new Map()}),/unretrieved_annotation_evidence/);
  assert.throws(()=>validateAnnotation(source,[{...output,certainty:'supported'}],{verifiedURLs:new Map([[cited,'Dictionary']])}),/missing_annotation_connection_evidence/);
  const duplicated=[output.sources[0],{...output.sources[0],url:cited+'?utm_source=openai',role:'lyric'}];
  assert.throws(()=>validateAnnotation(source,[{...output,kind:'cultural_reference',certainty:'supported',sources:duplicated}],
    {verifiedURLs:new Map([[cited,'Dictionary']])}),/missing_annotation_connection_evidence/);
  assert.throws(()=>validateAnnotation(source,[{...wordplay,anchors:[{sourceID:'L0001',quote:'false'}]}]),/invalid_annotation_anchor/);
});

test('automatic annotations recover an exact wrapped anchor and the retrieved Sina article URL',async()=>{
  const filename='detail-abcdefg1234567.d.html';
  const date='2006-05-11';
  const proposed=`https://www.sina.cn/news/${date}/${filename}`;
  const retrieved=`https://ent.sina.cn/music/ygangtai/${date}/${filename}`;
  const background='https://www.example.org/Topic_(history)';
  const citation=` ([example.org](${background}?utm_source=openai#section))`;
  const output={...wordplay,kind:'cultural_reference',text:wordplay.text+citation,
    anchors:[{sourceID:'L0001',quote:'「今天」'}],
    sources:[{url:proposed,role:'connection',reference:'Butterfly Lovers',claim:'The songwriter describes the reference in this interview.'+citation}]};
  let calls=0;
  const result=await generateContextAnnotations(source,'en',{apiKey:'test',fetchFn:async(_,request)=>{
    const body=JSON.parse(request.body),phase=++calls;
    const input=JSON.parse(body.input);
    if(phase===3) {
      assert.equal(input.proposals[0].url,retrieved);
      assert.equal(input.proposals[0].reference,'Butterfly Lovers');
    }
    const outputText=phase===3?{connections:[{index:0,url:retrieved,
      passage:`In ${input.title}, ${input.performers[0]} references the Butterfly Lovers.`}]}:{notes:[output]};
    return new Response(JSON.stringify({status:'completed',id:'test',model:body.model,service_tier:'default',
      usage:{input_tokens:10,output_tokens:10},output:[
        ...(phase===2?[{type:'web_search_call',status:'completed',action:{type:'search',sources:[{url:retrieved},{url:background}]}}]:[]),
        ...(phase===3?[{type:'web_search_call',status:'completed',action:{type:'open_page',url:retrieved}}]:[]),
        {type:'message',content:[{type:'output_text',text:JSON.stringify(outputText),annotations:[]}]}
      ]}));
  }});
  assert.deepEqual(result.notes[0].anchors,[{sourceID:'L0001',quote:'今天',lower:1,upper:3}]);
  assert.equal(result.notes[0].sources[0].url,retrieved);
  assert.equal(result.notes[0].text,wordplay.text);
  assert.equal(result.notes[0].sources[0].claim,'The songwriter describes the reference in this interview.');
  assert.deepEqual(result.audit.anchorRepairs,['outer_quote_marks']);
  assert.deepEqual(result.audit.evidenceRepairs,['retrieved_article_url']);
  assert.throws(()=>validateAnnotation(source,[{...wordplay,anchors:output.anchors}]),/invalid_annotation_anchor/);
  const article={...output,text:wordplay.text,anchors:wordplay.anchors,
    sources:[{...output.sources[0],claim:'The songwriter describes the reference in this interview.'}]};
  assert.throws(()=>validateAnnotation(source,[{...article,text:output.text}],
    {verifiedURLs:new Map()}),{message:'invalid_annotation'});
  assert.throws(()=>validateAnnotation(source,[{...article,text:wordplay.text+` ([wrong.example.org](${background}))`}],
    {verifiedURLs:new Map([[retrieved,'Interview'],[background,'Background']])}),{message:'invalid_annotation'});
  assert.throws(()=>validateAnnotation(source,[{...article,text:output.text,sources:[{...article.sources[0],url:retrieved}]}]),
    {message:'invalid_annotation'});

  for(const candidates of [
    [`https://news.other.com/${filename}`],
    [retrieved+'?edition=2'],
    [retrieved.replace('/music/ygangtai/','/sports/')],
    [retrieved.replace(date,'2006-05-12')]
  ]) {
    assert.throws(()=>validateAnnotation(source,[article],{verifiedURLs:new Map(candidates.map(url=>[url,'Interview']))}),
      /unretrieved_annotation_evidence/);
  }
  const unrelated={...article,sources:[{...article.sources[0],url:`https://www.example.com/news/${filename}`}]};
  assert.throws(()=>validateAnnotation(source,[unrelated],{
    verifiedURLs:new Map([[`https://sports.example.com/results/${filename}`,'Unrelated']])
  }),/unretrieved_annotation_evidence/);
  const hosted={...article,sources:[{...article.sources[0],url:`https://site1.github.io/news/${filename}`}]};
  assert.throws(()=>validateAnnotation(source,[hosted],{verifiedURLs:new Map([[`https://site2.github.io/news/${filename}`,'Interview']])}),
    /unretrieved_annotation_evidence/);
  assert.throws(()=>validateAnnotation(source,[{...article,anchors:[{sourceID:'L0001',quote:'「今 天」'}]}],
    {verifiedURLs:new Map([[retrieved,'Interview']])}),/invalid_annotation_anchor/);
});

test('direct evidence checks the exact page, recording and proposed reference before publication',async()=>{
  const url='https://example.org/daylily';
  const other='https://example.org/other';
  const direct={...wordplay,kind:'cultural_reference',text:'This song makes a documented reference to daylilies.',
    sources:[{url,role:'connection',reference:'daylilies',claim:'The songwriter describes the traditional significance of daylilies.'}]};
  const background={...wordplay,kind:'allusion',certainty:'possible',
    text:'This expression may suggest setting aside distress as a possible reading.',
    anchors:[{sourceID:'L0001',quote:'一首歌'}],
    sources:[{url:other,role:'background',claim:'This subject appears in historical sources about botany and plant symbolism.'}]};
  const positive='Original test song by Test artist refers to daylilies.';
  const opened={type:'open_page',url};
  const found={type:'find_in_page',url};
  const searched={type:'search',sources:[{url},{url:other}]};

  const recording=(title,artist)=>({...source,response:{...source.response,
    song:{...source.response.song,title:{original:title},artist:{original:artist}}}});
  for(const {action=opened,passage=positive,note=direct,confirmed=false,doc=source} of [
    {confirmed:true},
    {action:found,confirmed:true},
    {passage:'Test artist released Original test song in April. On the new single, Test artist refers to daylilies.',confirmed:true},
    {passage:'Test artist released Original test song via Music Co./Records. On the new single, Test artist refers to daylilies.',
      confirmed:true},
    {passage:'Test artist released Original test song in April. Another artist references daylilies.'},
    {passage:'Test artist performed Original test song (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed Original test song [2023 Remake], which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” – (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song,” — [2023 Remake], which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist said, “I wrote ‘Original test song’ (2023 Remake) about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist said, “I wrote ‘Original test song’ (2019 Original) about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist said, “My ‘Original Test’ song refers to daylilies.”'},
    {passage:'A reporter said, “It was a big release. Test artist wrote ‘Original test song’ [1] about daylilies.”'},
    {passage:'Test artist performed Say "Hello" (2023 Remake), which refers to daylilies.',
      doc:recording('Say "Hello" (2019 Original)','Test artist')},
    {passage:'Test artist performed Original test song” (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song!” (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song! (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” · (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” / (2023 Remake), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song.” [1] Daylilies are perennial flowers.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist wrote Original test song.[1] Another artist references daylilies.'},
    {passage:'Test artist wrote Original test song.[1] girl in red references daylilies.'},
    {passage:'Test artist wrote Original test song.[1] 2024 recordings by another artist reference daylilies.'},
    {passage:'Test artist wrote Original test song in 2019.[1024] girl in red references daylilies.'},
    {passage:'Test artist wrote Original test song[1]. girl in red references daylilies.'},
    {passage:'Test artist wrote Original test song[1]. 2024 recordings by another artist reference daylilies.'},
    {passage:'Test artist wrote Original test song[1]. Test artist says the track references daylilies.',confirmed:true},
    {passage:'Test artist wrote Original test song./Another artist references daylilies.'},
    {passage:'Test artist wrote Original test song in 2019. [1] Another artist references daylilies.'},
    {passage:'Test artist released Original test song in 2019.[2][3] Critics say another artist references daylilies.'},
    {passage:'測試歌手演唱了《歌曲》。[1]另一位歌手的作品提到daylilies。',doc:recording('歌曲','測試歌手')},
    {passage:'Test artist wrote Original test song in 2019. (Another artist’s cover references daylilies.)'},
    {passage:'Test artist (who wrote Original test song. Another artist references daylilies.) toured.'},
    {passage:'Test artist wrote Original test song in 2019 (see notes. Another artist references daylilies).'},
    {passage:'Test artist released Original test song.[1] Test artist says the track references daylilies.',confirmed:true},
    {passage:'Test artist performed “Original test song.” [1] Test artist said it references daylilies.',confirmed:true},
    {passage:'Test artist’s “Another song (Stay With Me Live)” refers to daylilies.',
      doc:recording('Stay With Me Live (BBC Session)','Test artist')},
    {passage:'Test artist’s “Another song (‘Stay With Me Live’)” refers to daylilies.',
      doc:recording('Stay With Me Live (BBC Session)','Test artist')},
    {passage:'(Test artist’s “Another Song: ‘Original test song’” uses the image of daylilies).'},
    {passage:'測試歌手演唱了《別首歌【歌曲】》，提到daylilies。',doc:recording('歌曲','測試歌手')},
    {passage:'The liner notes cover various allusions (Test artist’s “Original test song” uses the image of daylilies).',confirmed:true},
    {passage:'Test artist’s debut single (“Original test song”) uses the image of daylilies.',confirmed:true},
    {passage:'Test artist’s debut single (“Original test song”) (2023 Remake) uses the image of daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist’s debut single (“Original test song”) [2023 Remake] uses the image of daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist’s debut single (“Original test song”) (2019 Original) uses the image of daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist’s debut single (“Original test song”) [2019 Original] uses the image of daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist’s debut single ((“Original test song”) (2019 Original)) [2023 Remake] uses the image of daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist recorded “Original test song” in 2019. Test artist said, “Our single (‘Original test song’) [2023 Remake] is about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist recorded “Original test song” in 2019. Test artist said, “Our single (‘Original test song’) (2019 Original) is about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist recorded “Original test song” in 2019. Test artist said, “Our single (titled ‘Original test song’) [2023 Remake] is about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist recorded “Original test song” in 2019. Test artist said, “Our single (titled ‘Original test song’) [2019 Original] is about daylilies.”',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist’s Original test song refers to daylilies (in the remake, Original test song (2023 Remake)).',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed Original test song, which refers to daylilies [as Original test song (2023 Remake)].',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'【Original test song】 by Test artist refers to daylilies.',confirmed:true},
    {passage:'測試歌手演唱了【歌曲】，提到daylilies。',doc:recording('歌曲','測試歌手'),confirmed:true},
    {passage:'【Original test song】 (2023 Remake) by Test artist refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “(I Can’t Get No) Satisfaction” (2019 Original), which refers to daylilies.',
      doc:recording('(I Can’t Get No) Satisfaction (2019 Original)','Test artist'),confirmed:true},
    {passage:"Test artist performed 'Summer of '69', which refers to daylilies.",
      doc:recording("Summer of '69",'Test artist'),confirmed:true},
    {passage:'Test artist performed ‘Summer of ’69’, which refers to daylilies.',
      doc:recording("Summer of '69",'Test artist'),confirmed:true},
    {passage:'Test artist performed “Stay With Me (Live at Wembley)”, which refers to daylilies.',
      doc:recording('Stay With Me Live (BBC Session)','Test artist')},
    {passage:'Test artist performed “Stay With Me (Live) Tonight”, which refers to daylilies.',
      doc:recording('Stay With Me Live Tonight','Test artist')},
    {passage:'Test artist performed “Stay With Me (Live) Tonight”, which refers to daylilies.',
      doc:recording('Stay With Me (Live) Tonight','Test artist'),confirmed:true},
    {passage:'Test artist performed ‘Don’t Stop’, which refers to daylilies.',
      doc:recording('Don’t Stop','Test artist'),confirmed:true},
    {passage:"Test artist performed 'Don't Stop', which refers to daylilies.",
      doc:recording("Don't Stop",'Test artist'),confirmed:true},
    {passage:'Test artist refers to daylilies in “Original test song (Live at St. James Theatre)”.',
      doc:recording('Original test song (Live at St. James Theatre)','Test artist'),confirmed:true},
    {passage:'Test artist performed “Original test song (Live at St. James Theatre)”, which refers to daylilies.',
      doc:recording('Original test song (Live at St. James Theatre)','Test artist'),confirmed:true},
    {passage:"Test artist performed ‘Original test song’ [2023 Remake], which refers to daylilies.",
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'測試歌手演唱的《歌曲》(2023版)提到daylilies。',doc:recording('歌曲 (2019版)','測試歌手')},
    {passage:'“Weird Al” Yankovic performed Original test song[1], which refers to daylilies.',
      doc:recording('Original test song','Weird Al Yankovic'),confirmed:true},
    {passage:'Test artist performed Say “Hello”, which refers to daylilies.',
      doc:recording('Say "Hello"','Test artist'),confirmed:true},
    {passage:'Test artist performed ‘Original test song’ (released in April), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist performed “Original test song” (released in April) [2023 Remake], which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song (2019 Original)” [2023 Remake], which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” [2023 Remake (Live)], which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song [101]”, which refers to daylilies.',
      doc:recording('Original test song [102]','Test artist')},
    {passage:'Test artist performed “Original test song [102]”, which refers to daylilies.',
      doc:recording('Original test song [102]','Test artist'),confirmed:true},
    {passage:'Test artist’s “Original Test” song refers to daylilies.'},
    {passage:'Test artist performed “Original test song” (released on April 99, 2024), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist')},
    {passage:'Test artist performed “Original test song” (released on February 29, 2020), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist performed “Original test song” (released in April), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist performed Original test song (2019 Original), which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist performed Original test song, which refers to daylilies.',
      doc:recording('Original test song (2019 Original)','Test artist'),confirmed:true},
    {passage:'Test artist recorded Daylilies Today, and Daylilies Today became an anthem.',
      doc:recording('Daylilies Today (2019 Remaster)','Test artist')},
    {passage:'周深的《花開忘憂》使用了daylilies的意象。',doc:recording('花开忘忧','Zhou Shen'),confirmed:true},
    {passage:'歌曲Original test song由Test artist演唱并提到daylilies的象征。',confirmed:true},
    {passage:'Daylilies have a long history in botany and plant symbolism.'},
    {passage:'Original test song by a different artist refers to daylilies.'},
    {passage:'Original test song by another artist refers to daylilies. Test artist attended the premiere.'},
    {passage:'Original test song by FakeTest artist初音 refers to daylilies.',
      doc:recording('Original test song','Test artist初音')},
    {passage:'Original test song by Test artist refers to lilies.'},
    {passage:'Original test song … Test artist … daylilies'},
    {passage:'Original test songwriter Test artist refers to daylilies.'},
    {action:{type:'open_page',url:other}},
    {action:searched},
    {note:{...direct,sources:[{...direct.sources[0],reference:'Test artist'}]},
      passage:'Original test song by Test artist is a popular release by Test artist.'},
    {note:{...direct,sources:[{...direct.sources[0],reference:''}]}},
    {note:{...direct,kind:'idiom'}}
  ]) {
    let phase=0;
    const result=await generateContextAnnotations(doc,'en',{apiKey:'test',fetchFn:async(_,request)=>{
      const model=JSON.parse(request.body).model;
      phase++;
      const data=phase===3?{connections:[{index:0,url,passage}]}:{notes:[note,background]};
      return annotationResponse(model,data,phase===2?[searched]:phase===3?[action]:[]);
    }});
    assert.deepEqual(result.notes.map(note=>note.sources[0].role),confirmed?['connection','background']:['background'],passage);
    assert.deepEqual(result.audit.drops,confirmed?[]:['unconfirmed_song_connection']);
    assert.equal(phase,note.kind!=='idiom'&&note.sources[0].reference?3:2);
  }
});

function annotationResponse(model,data,actions=[]) {
  return new Response(JSON.stringify({status:'completed',id:'test',model,service_tier:'default',
    usage:{input_tokens:10,output_tokens:10},output:[
      ...actions.map(action=>({type:'web_search_call',status:'completed',action})),
      {type:'message',content:[{type:'output_text',text:JSON.stringify(data),annotations:[]}]}
    ]}));
}

test('opening a guessed URL during verification cannot make it a publishable source',async()=>{
  const url='https://example.org/guessed';
  const note={...wordplay,kind:'idiom',sources:[{url,role:'background',claim:'This dictionary defines the traditional idiom.'}]};
  let phase=0;
  await assert.rejects(generateContextAnnotations(source,'en',{apiKey:'test',fetchFn:async(_,request)=>{
    const model=JSON.parse(request.body).model;
    return annotationResponse(model,{notes:[note]},++phase===2?[{type:'open_page',url}]:[]);
  }}),{code:'invalid_annotation_set'});
  assert.equal(phase,2);
});

test('a known-cost direct check failure retains background notes, and unknown cost follows recovery',async()=>{
  const url='https://example.org/known';
  const direct={...wordplay,kind:'cultural_reference',
    sources:[{url,role:'connection',reference:'daylilies',claim:'A published interview names the song and its reference to daylilies.'}]};
  // The background note shares the anchor of the earlier direct proposal.
  const background={...wordplay,kind:'idiom',
    sources:[{url,role:'background',claim:'This dictionary defines the traditional idiom.'}]};
  for(const status of [429,503,'before_dispatch']) {
    let phase=0;
    const work=generateContextAnnotations(source,'en',{apiKey:'test',fetchFn:async(_,request)=>{
      const model=JSON.parse(request.body).model;
      if(++phase===3)return new Response(null,{status});
      return annotationResponse(model,{notes:[direct,background]},phase===2?[{type:'search',sources:[{url}]}]:[]);
    },onStage:async(stage,_,{starting})=>{
      if(status==='before_dispatch'&&stage==='connection_check'&&starting)throw new Error('database unavailable');
    }});
    if(status===429) {
      const result=await work;
      assert.deepEqual(result.notes.map(note=>note.sources[0].role),['background']);
      assert.equal(result.audit.connectionCheckError,'annotation_provider_busy');
      assert.deepEqual(result.audit.drops,['unconfirmed_song_connection']);
      assert.ok(result.micros>10_000);
    } else if(status===503) {
      await assert.rejects(work,{code:'annotation_provider_failed',micros:null,retryable:false});
    } else await assert.rejects(work,{code:'annotation_stage_not_dispatched',retryable:true});
    assert.equal(phase,status==='before_dispatch'?2:3);
  }
});

test('HTTP read automatically schedules a missing language in the background and fences the source hash',async t=>{
  const {store,doc}=await fixture(t);
  const tasks=[];
  const route=createSongLibraryService({store,apiKey:'test',selectionRevision:source.selectionRevision,waitUntilFn(work){tasks.push(work);},
    annotationFactory:(db,options)=>contextAnnotationService(db,{...options,limits,generate:publishEmpty})});
  const call=async overrides=>{
    const req={method:'POST',lyricaUser:{id:'reader-a'},body:{action:'annotations',documentID:doc.id,sourceHash:doc.sourceHash,language:'zh-Hant',...overrides}};
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){return {code:this.code,body};}};
    return route(req,res);
  };
  assert.equal((await call({sourceHash:'different'})).code,409);
  const pending=await call({});
  assert.equal(pending.code,202);
  assert.equal(pending.body.annotationResult.state,'queued');
  await Promise.all(tasks);
  const ready=(await call({})).body.annotationResult;
  assert.deepEqual(ready.notes,[]);
  const contract=JSON.parse(await readFile(new URL('../../contracts/song-library.schema.json',import.meta.url),'utf8'));
  assert.deepEqual(validateSchema(contract,{version:1,annotationResult:ready}),[]);
  const {notes,...malformed}=ready;
  assert.ok(validateSchema(contract,{version:1,annotationResult:malformed}).length);
  assert.equal(tasks.length,1);
});

test('known target controls catch confident wrong-language and wrong-script text',()=>{
  for(const [language,text] of Object.entries(textFor))
    validateAnnotationLanguage([{...wordplay,text}],language);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:textFor.en}],'fr'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:textFor['zh-Hans']}],'zh-Hant'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:textFor['zh-Hant']}],'zh-Hans'),/invalid_annotation_language/);
  validateAnnotationLanguage([{...wordplay,text:'著名的历史人物乾隆在这里借指一位皇帝。'}],'zh-Hans');
  validateAnnotationLanguage([{...wordplay,text:'周杰倫唱到皇后與鄰里曾經熟悉的故事。'}],'zh-Hant');
  const named={...source,response:{...source.response,song:{...source.response.song,title:{original:'傳統故事'}}}};
  validateAnnotationLanguage([{...wordplay,text:'这句借用了《傳統故事》，是著名的传说。'}],'zh-Hans',named);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:'这句写着《任意傳統詞彙》，意思是听不明白。'}],
    'zh-Hans',named),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,text:'la tradición tradition culturelle du genre musical.'}],
    'en'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,
    text:'This is mostly an English explanation describing the festival 春節.'}],'zh-Hant'),/invalid_annotation_language/);
  assert.throws(()=>validateAnnotationLanguage([{...wordplay,
    sources:[{claim:'Une vieille histoire.'}]}],'en'),/invalid_annotation_language/);
});

test('spend ceiling prevents dispatch and a worker with no queued work expires stale claims',async t=>{
  const {store,db,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async()=>assert.fail('provider should not be called')});
  await db.query('UPDATE library_settings SET emergency_daily_micros=1 WHERE id=1');
  await prepare(service,doc,'en');
  assert.equal((await request(service,doc,'en')).state,'queued');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM library_spend_operations WHERE context_annotation_id IS NOT NULL')).rows[0].count,0);
  await db.query('UPDATE library_settings SET emergency_daily_micros=10000000 WHERE id=1');
  let begin,finish;
  const entered=new Promise(resolve=>{begin=resolve;});
  const hold=new Promise(resolve=>{finish=resolve;});
  const stalled=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async(_,language,{onStage})=>{
      await onStage('draft',{clientRequestID:'started'},{starting:true});
      begin();await hold;return {notes:[wordplay],micros:490};
    }});
  const work=prepare(stalled,doc,'en');
  await entered;
  await db.query("UPDATE context_annotation_sets SET started_at=now()-interval '7 minutes'");
  assert.equal((await service.drain()).expired,1);
  assert.equal((await request(service,doc,'en')).state,'unknown');
  assert.equal((await db.query("SELECT state FROM library_spend_operations WHERE kind='context_annotation'")).rows[0].state,'unknown');
  finish();await work;
  assert.equal((await request(service,doc,'en')).state,'unknown');
  assert.equal((await db.query("SELECT state FROM library_spend_operations WHERE kind='context_annotation'")).rows[0].state,'settled');
});

test('ordinary lyrics and translations are independent of localized annotation preparation',async t=>{
  const {store}=await fixture(t);
  const tasks=[],languages=[];
  const route=createSongLibraryService({store,apiKey:'test',selectionRevision:source.selectionRevision,
    loadLyrics:async()=>structuredClone(source.response),waitUntilFn(work){tasks.push(work);},
    annotationFactory:(db,options)=>contextAnnotationService(db,{...options,limits,
      generate:async(_,language)=>{languages.push(language);return {notes:[],micros:490,audit:{}};}})});
  const call=async body=>{
    const req={method:'POST',lyricaUser:{id:'reader-a'},body};
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){return {code:this.code,body};}};
    return route(req,res);
  };
  const lyrics={action:'lyrics',recording:{catalog_id:'1234',artist:'Test artist',title:'Original test song',duration:12}};
  const first=await call(lyrics);
  assert.equal(first.body.state,'ready');
  assert.equal(tasks.length,0);
  const {id,sourceHash}=first.body.document;
  assert.equal((await call(lyrics)).body.document.id,id);
  const annotation={action:'annotations',documentID:id,sourceHash,language:'es'};
  assert.equal((await call(annotation)).body.annotationResult.state,'queued');
  await Promise.all(tasks);
  assert.equal((await call(annotation)).body.annotationResult.state,'ready');
  assert.equal(tasks.length,1);
  assert.deepEqual(languages,['es']);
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
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async()=>{markStarted();await hold;return {notes:[wordplay],micros:500,audit:{}};}});
  const work=prepare(service,doc,'en');
  await started;
  const chosen=await publishEditorialAnnotations(db,doc,'en',null,[{...wordplay,text:'This editorial note deliberately replaces the automatic candidate.'}]);
  finish();
  await work;
  assert.equal((await request(service,doc,'en')).revisionID,chosen);
  await db.query('UPDATE lyric_documents SET superseded_by=id WHERE id=$1',[doc.id]);
  const withdrawal=await publishEditorialAnnotations(db,doc,'en',chosen,[]);
  assert.equal((await request(service,doc,'en')).revisionID,withdrawal);
  assert.deepEqual((await request(service,doc,'en')).notes,[]);
});


test('known-cost failures retry through the ledger and an explicit regeneration preserves the automatic head',async t=>{
  const {store,db,doc}=await fixture(t);
  let calls=0;
  const service=contextAnnotationService(store,{apiKey:'test',limits,logger:{error(){}},selectionRevision:source.selectionRevision,
    generate:async()=>{
      if(++calls===1)throw Object.assign(new Error('busy'),{code:'annotation_provider_busy',retryable:true,micros:0});
      return {notes:[wordplay],micros:800};
    }});
  await prepare(service,doc,'en');
  const intermediate=await service.request(doc,'en','reader-a');
  assert.deepEqual(intermediate,{result:{state:'queued'},dispatch:null});
  await db.query("UPDATE context_annotation_sets SET eligible_at=now()");
  assert.equal((await service.drain()).ready,1);
  const previous=await request(service,doc,'en');
  assert.equal(previous.state,'ready');
  assert.deepEqual((await db.query("SELECT state,accounted_micros FROM library_spend_operations ORDER BY created_at")).rows,
    [{state:'settled',accounted_micros:0},{state:'settled',accounted_micros:800}]);
  await assert.rejects(requeueAnnotation(db,doc,'en',source.selectionRevision),{code:'annotation_not_retryable'});
  await requeueAnnotation(db,doc,'en',source.selectionRevision,previous.revisionID);
  assert.equal((await request(service,doc,'en')).revisionID,previous.revisionID);
  assert.equal((await service.drain()).ready,1);
  const next=await request(service,doc,'en');
  assert.notEqual(next.revisionID,previous.revisionID);
  const editorial=await publishEditorialAnnotations(db,doc,'en',next.revisionID,[]);
  await assert.rejects(requeueAnnotation(db,doc,'en',source.selectionRevision,editorial),{code:'annotation_not_retryable'});
});

test('unknown provider outcome is charged and fenced until the operator reconciles it',async t=>{
  const {store,db,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',limits,logger:{error(){}},selectionRevision:source.selectionRevision,
    generate:async()=>{throw Object.assign(new Error('transport'),{code:'annotation_provider_unknown'});}});
  await prepare(service,doc,'en');
  assert.equal((await request(service,doc,'en')).state,'unknown');
  assert.equal((await db.query('SELECT held FROM library_spend_totals')).rows[0].held,'150000');
  await assert.rejects(requeueAnnotation(db,doc,'en',source.selectionRevision),{code:'annotation_not_retryable'});
  const {id}=(await db.query("SELECT id FROM library_spend_operations WHERE kind='context_annotation'")).rows[0];
  await settleUnknownAnnotationSpend(db,id,1000);
  assert.equal((await db.query('SELECT held FROM library_spend_totals')).rows[0].held,'0');
  await assert.rejects(requeueAnnotation(db,doc,'en',source.selectionRevision,'00000000-0000-4000-8000-000000000000'),
    {code:'annotation_not_retryable'});
  await requeueAnnotation(db,doc,'en',source.selectionRevision);
  assert.equal((await request(service,doc,'en')).state,'queued');
});

test('disabled configuration and imported sources do not enqueue paid work',async t=>{
  const {store,db,doc}=await fixture(t);
  const disabled=contextAnnotationService(store,{apiKey:'test',limits:{...limits,enabled:false},selectionRevision:source.selectionRevision});
  assert.equal((await request(disabled,doc,'en')).state,'unavailable');
  const enabled=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision});
  assert.equal((await request(enabled,{...doc,selectedSource:true},'en')).state,'unavailable');
  assert.equal((await request(enabled,{...doc,modelContext:{}},'en')).state,'unavailable');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM context_annotation_sets')).rows[0].n,0);
});

test('late role provision supports annotation runtime work and narrow account cleanup',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await migrateLibrary({transaction:fn=>db.transaction(tx=>fn({query:async(text,args)=>args?.length?tx.query(text,args):(await tx.exec(text)).at(-1)}))});
  await db.exec('CREATE ROLE lyrica_runtime_v1 NOLOGIN; CREATE ROLE lyrica_account_v1 NOLOGIN;');
  await replayMembershipRoleGrants(db);
  // Existing Song Library grants predate these new objects. Match their
  // permissions before exercising the annotation-only migration grants.
  await db.exec(`GRANT SELECT ON library_settings,library_users,lyric_documents,lyric_requests,library_spend_totals TO lyrica_runtime_v1;
    GRANT UPDATE(enabled,review_enabled) ON library_settings TO lyrica_runtime_v1;
    GRANT UPDATE(auth_window) ON library_users TO lyrica_runtime_v1;
    GRANT UPDATE(superseded_by) ON lyric_documents TO lyrica_runtime_v1;
    GRANT SELECT,INSERT,UPDATE ON library_spend_operations TO lyrica_runtime_v1;
    GRANT INSERT ON library_spend_events TO lyrica_runtime_v1;`);
  const owner={query:(...args)=>db.query(...args),transaction:fn=>db.transaction(fn)};
  const store=new SongLibraryStore(owner);
  await store.configure({enabled:true,dailyMicros:1_000_000,monthlyMicros:5_000_000});
  await store.createUser('reader-a','token-a');
  const doc=await store.saveDocument(source);
  const restricted=fn=>db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE lyrica_runtime_v1');return fn(tx);});
  const runtimeDB={query:(...args)=>restricted(tx=>tx.query(...args)),transaction:restricted};
  const service=contextAnnotationService(new SongLibraryStore(runtimeDB),{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async(_,language,{onStage})=>{
      await onStage('draft',{clientRequestID:'test-draft'},{starting:true});
      await onStage('draft',{clientRequestID:'test-draft',responseID:'test-response',estimatedMicros:500},{starting:false});
      return {notes:[wordplay],micros:500};
    }});
  await prepare(service,doc,'en');
  assert.equal((await service.drain()).expired,0);
  const ready=await request(service,doc,'en');
  await reportAnnotation(runtimeDB,'reader-a',doc,'en',ready.revisionID,ready.notes[0].id,'report');
  await db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE lyrica_account_v1');
    await tx.query('DELETE FROM public.context_annotation_reports WHERE user_id=$1',['reader-a']);
    await tx.query('UPDATE public.context_annotation_sets SET queued_by=NULL WHERE queued_by=$1',['reader-a']);
  });
  await assert.rejects(db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE lyrica_account_v1');
    return tx.query('SELECT detail FROM context_annotation_reports');
  }),{code:'42501'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM context_annotation_reports')).rows[0].n,0);
  assert.equal((await db.query('SELECT queued_by FROM context_annotation_sets')).rows[0].queued_by,null);
});


test('successful draft and ambiguous verification retain distinct correlations and known draft usage',async t=>{
  const {store,db,doc}=await fixture(t);
  const calls=[];
  const service=contextAnnotationService(store,{apiKey:'test',limits,logger:{error(){}},selectionRevision:source.selectionRevision,
    generate:(doc,language,options)=>generateContextAnnotations(doc,language,{...options,fetchFn:async(_,request)=>{
      const requestID=request.headers['X-Client-Request-Id'];
      calls.push(requestID);
      const operation=(await db.query('SELECT context_annotation_stages FROM library_spend_operations')).rows[0];
      if(calls.length===2) {
        assert.equal(operation.context_annotation_stages.draft.responseID,'resp_test_draft');
        assert.equal(operation.context_annotation_stages.draft.estimatedMicros,15);
        assert.equal(operation.context_annotation_stages.verification.clientRequestID,requestID);
        throw new Error('transport timeout');
      }
      assert.equal(operation.context_annotation_stages.draft.clientRequestID,requestID);
      return new Response(JSON.stringify({model:JSON.parse(request.body).model,service_tier:'default',status:'completed',
        id:'resp_test_draft',usage:{input_tokens:40,output_tokens:20},output:[{type:'message',content:[
          {type:'output_text',text:JSON.stringify({notes:[wordplay]})}]}]}),{headers:{'x-request-id':'req_test_draft'}});
    }})});
  await prepare(service,doc,'en');
  const row=(await db.query('SELECT state,accounted_micros,provider_id,context_annotation_stages FROM library_spend_operations')).rows[0];
  assert.equal(row.state,'unknown');
  assert.equal(row.accounted_micros,150000);
  assert.equal(row.provider_id,'resp_test_draft');
  assert.equal(row.context_annotation_stages.draft.requestID,'req_test_draft');
  assert.equal(row.context_annotation_stages.draft.estimatedMicros,15);
  assert.equal(row.context_annotation_stages.verification.estimatedMicros,null);
  assert.notEqual(calls[0],calls[1]);
});

test('an expired worker can settle billing before the sweeper without publishing',async t=>{
  const {store,db,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async()=>{
      await db.query("UPDATE context_annotation_sets SET started_at=now()-interval '7 minutes'");
      return {notes:[wordplay],micros:700};
    }});
  await prepare(service,doc,'en');
  assert.equal((await request(service,doc,'en')).state,'queued');
  assert.deepEqual((await db.query('SELECT state,accounted_micros FROM library_spend_operations')).rows,
    [{state:'settled',accounted_micros:700}]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM context_annotation_revisions')).rows[0].n,0);
});

test('annotation drain failures are visible to the scheduled alert monitor',async()=>{
  const environment={VERCEL_ENV:'production',OPENAI_API_KEY:'fixture',CRON_SECRET:'q'.repeat(32)};
  let workerError,drainFinished=false;
  const route=createReviewReportsHandler({env:environment,db:{},run:async()=>({state:'empty'}),
    drainAnnotations:async()=>{
      await new Promise(resolve=>setImmediate(resolve));
      drainFinished=true;
      throw new Error('annotation storage down');
    },
    alerts:async result=>{assert.equal(drainFinished,true);workerError=result.workerError;}});
  const req={method:'GET',headers:{authorization:`Bearer ${environment.CRON_SECRET}`}};
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){return {code:this.code,body};}};
  assert.deepEqual(await route(req,res),{code:200,body:{state:'empty',contextAnnotations:{code:'worker_unavailable'}}});
  assert.equal(workerError,true);
});

test('automatic context generation admits non-Mandarin catalog sources through the same entry point',async t=>{
  const {store}=await fixture(t);
  const generated=[];
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async(doc,language)=>{
      generated.push([doc.response.song.language,language]);
      return {notes:[{...wordplay,anchors:[{sourceID:'L0001',quote:doc.structure.occurrences[0].lyricText}]}],micros:500};
    }});
  const inputs={ja:'鶴の恩返しを思い出す',ko:'오래된 이야기를 다시 부른다',es:'Vuelvo a contar el cuento'};
  for(const [language,text] of Object.entries(inputs)) {
    const doc=await store.saveDocument({...source,id:`document-${language}`,recordingKey:`recording-${language}`,
      requestKey:`request-${language}`,sourceHash:`source-${language}`,
      response:{...source.response,song:{...source.response.song,language},lines:[{original:text,timestamp:0}]},
      structure:{speakers:[],occurrences:[{...source.structure.occurrences[0],lyricText:text,sourceText:text}]}});
    await prepare(service,doc,'en');
    assert.equal((await request(service,doc,'en')).notes[0].anchors[0].quote,text);
  }
  assert.deepEqual(generated,[['ja','en'],['ko','en'],['es','en']]);
});


test('editorial publication cancels a queued automatic job without a provider call',async t=>{
  const {store,db,doc}=await fixture(t);
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async()=>assert.fail('editorial head already exists')});
  const {dispatch}=await service.request(doc,'en','reader-a');
  assert(dispatch);
  const revision=await publishEditorialAnnotations(db,doc,'en',null,[wordplay]);
  assert.equal(await service.run(dispatch,doc),'deferred');
  assert.deepEqual(await service.request(doc,'en','reader-a',revision),{
    result:{state:'unchanged',revisionID:revision},dispatch:null});
  assert.equal((await db.query('SELECT state FROM context_annotation_sets')).rows[0].state,'idle');
});


test('expired work with no dispatched provider stage or only known usage settles and requeues',async t=>{
  const {store,db,doc}=await fixture(t);
  let entered,release,stagesReady=0;
  const running=new Promise(resolve=>{entered=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const service=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,
    generate:async(_,language,{onStage})=>{
      if(language==='fr') {
        await onStage('draft',{clientRequestID:'recorded'},{starting:true});
        await onStage('draft',{clientRequestID:'recorded',responseID:'resp_known',estimatedMicros:725},{starting:false});
      }
      if(++stagesReady===2)entered();
      await hold;
      return {notes:[],micros:725};
    }});
  const pending=['en','fr'].map(language=>prepare(service,doc,language));
  await running;
  await db.query("UPDATE context_annotation_sets SET started_at=now()-interval '7 minutes'");
  try {
    assert.equal((await service.drain()).expired,2);
    assert.equal((await request(service,doc,'en')).state,'queued');
    assert.equal((await request(service,doc,'fr')).state,'queued');
    assert.deepEqual((await db.query('SELECT state,accounted_micros FROM library_spend_operations ORDER BY accounted_micros')).rows,
      [{state:'settled',accounted_micros:0},{state:'settled',accounted_micros:725}]);
  } finally {release();await Promise.all(pending);}
});

test('one failing cron wave does not block later jobs',async t=>{
  const {store,db,doc}=await fixture(t);
  const a=contextAnnotationService(store,{apiKey:'test',limits,selectionRevision:source.selectionRevision,generate:publishEmpty});
  await a.request(doc,'en','reader-a');
  for(const language of ['fr','es','zh-Hans','zh-Hant'])await a.request(doc,language,'reader-a');
  const docs=await db.query('SELECT id,language FROM context_annotation_sets ORDER BY eligible_at,created_at');
  const failing=new Set(docs.rows.slice(0,4).map(row=>row.id));
  const originalQuery=db.query;
  const wrapped={...store,document:store.document.bind(store),db:{...db,transaction:fn=>db.transaction(tx=>fn({
    query:(sql,args)=>{
      if(sql.startsWith('SELECT *,eligible_at')&&failing.has(args[0]))throw new Error('one job cannot be loaded');
      return tx.query(sql,args);
    }
  })),query:originalQuery}};
  const drain=contextAnnotationService(wrapped,{apiKey:'test',limits,selectionRevision:source.selectionRevision,generate:publishEmpty});
  const result=await drain.drain();
  assert.equal(result.storageErrors,4);
  assert.equal(result.ready,1);
  assert.equal(result.examined,5);
});
