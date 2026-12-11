import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makeDocument} from '../../api/utils/song-library/document.js';
import {profileFor} from '../../api/utils/pronunciation-aids.js';
import {arabicSegments,latinPunctuation,readingUnits,readingEligible,readingRequest,readingRequests,readingParts,parseReadings,normalizeReading,
  arabicAnnotation,generateArabicReadings,ARABIC_READING_ENGINE,MAX_ARABIC_WORDS} from '../../api/utils/arabic-readings.js';
import {validateSchema} from '../contracts/schema-validator.js';

const schema=JSON.parse(await readFile(new URL('../../contracts/pronunciation-aid.schema.json',import.meta.url)));
function arabicDoc(lines,language='ar') {
  const request={catalog_id:'1',artist:'Lyrica test',title:'قلبي معاك',album:null,duration:180,storefront:null};
  const response={song:{title:{original:request.title},artist:{original:request.artist},language,duration:180},
    lines:lines.map(original=>({original,romanized:'',timestamp:null})),metadata:{},quality:{partial:false,instrumental:false}};
  return makeDocument(request,response,'lyrica-test',{});
}
const reply=(doc,dialect,readings)=>JSON.stringify({dialect,lines:Object.fromEntries(readingUnits(doc).units.map(u=>[u.id,
  Object.fromEntries(u.words.map((_,i)=>[`w${i+1}`,readings[u.id][i]]))]))});
const lines=['قلبي معاك في كل مكان','إنت عمري يا baby','يا حبيبيييي، خليك جنبي','keep it','قلبي معاك في كل مكان'];
const readings={u1:['’albi','ma’aak','fi','koll','makaan'],u2:['inta','’omri','ya'],u3:['ya','habiibi','khalliik','gambi']};

test('Arabic words are letter runs; Latin words, punctuation, digits and spaces stay verbatim',()=>{
  assert.deepEqual(arabicSegments('إنت عمري يا baby').map(s=>[s.lower,s.upper,s.source,s.word]),
    [[0,3,'إنت',true],[3,4,' ',false],[4,8,'عمري',true],[8,9,' ',false],[9,11,'يا',true],[11,16,' baby',false]]);
  // Tatweel and vowel marks stay inside their word; the Arabic comma ends it.
  assert.deepEqual(arabicSegments('حبيـــبي، قَلْبي').map(s=>[s.source,s.word]),[['حبيـــبي',true],['، ',false],['قَلْبي',true]]);
  // Clitics stay on the word, as the app's tokenizer keeps them.
  assert.deepEqual(arabicSegments('وحبيبي بالقلب').filter(s=>s.word).map(s=>s.source),['وحبيبي','بالقلب']);
  // Tatweel alone and Arabic-Indic digits are not words.
  assert.deepEqual(arabicSegments('ـــ ٢٠٢٤').map(s=>s.word),[false,false]);
});
test('the Latin line shows Arabic punctuation and digits in Latin form and drops direction marks',()=>{
  assert.equal(latinPunctuation('، ؟ ؛ ٢٠٢٤ ۴ ‏ـ'),', ? ; 2024 4 ');
});
test('a request reads each distinct Arabic line once, with words cut by the server',()=>{
  const doc=arabicDoc(lines),{units}=readingUnits(doc);
  assert.deepEqual(units.map(u=>[u.id,u.words]),[['u1',['قلبي','معاك','في','كل','مكان']],['u2',['إنت','عمري','يا']],['u3',['يا','حبيبيييي','خليك','جنبي']]]);
  const body=readingRequest(doc);
  assert.equal(body.model,'gpt-6-astra');assert.deepEqual(body.reasoning,{effort:'medium'});assert.equal(body.max_output_tokens,2000+40*12);assert.equal(body.store,false);assert.equal(body.text.format.strict,true);
  const schemaLines=body.text.format.schema.properties.lines;
  assert.deepEqual(schemaLines.required,['u1','u2','u3']);
  assert.deepEqual(schemaLines.properties.u2.required,['w1','w2','w3']);
  const input=JSON.parse(body.input[0].content);
  assert.equal(input.title,'قلبي معاك');assert.deepEqual(input.lines[1],{id:'u2',text:'إنت عمري يا baby',words:{w1:'إنت',w2:'عمري',w3:'يا'}});
  assert.match(body.instructions,/Cairo g for ج/);
  assert.ok(readingEligible(doc));
  assert.equal(readingEligible(arabicDoc(['keep it'])),false);
  assert.equal(readingEligible(arabicDoc(lines,'fa')),false);
  // The detector tags Arabic script `arb`; Arabic in Latin letters is its own tag and gets no reading line.
  assert.equal(readingEligible(arabicDoc(lines,'arb')),true);assert.equal(readingEligible(arabicDoc(lines,'ar-Latn')),false);
  // A privately registered source starts no paid work.
  assert.equal(readingEligible({...doc,selectedSource:{provider:'x'}}),false);assert.equal(readingEligible({...doc,selectedSourceCapsule:'x'}),false);
  const long=['قلب','حب','نور','ليل','عين'].map(word=>Array(150).fill(word).join(' '));
  assert.ok(5*150>MAX_ARABIC_WORDS&&4*150<=MAX_ARABIC_WORDS);assert.equal(readingEligible(arabicDoc(long)),false);assert.ok(readingEligible(arabicDoc(long.slice(0,4))));
});
test('a reply must give exactly one Latin reading per word',()=>{
  const doc=arabicDoc(lines),good=reply(doc,'egyptian',readings);
  assert.deepEqual(parseReadings(good,doc),{dialect:'egyptian',readings});
  // Other apostrophes and capitals are normalized; the stored reading uses ’.
  assert.equal(normalizeReading(" 'Omri "),'’omri');assert.equal(normalizeReading('wi  lamma'),'wi lamma');
  assert.equal(normalizeReading('inṭafaʾ'),'intafa’');assert.equal(normalizeReading('Ḥabībī'),'habiibii');
  assert.equal(normalizeReading('ʕašaq'),'’ashaq');assert.equal(normalizeReading('bḥəbbək'),'bhebbek');assert.equal(normalizeReading('café'),'cafe');
  assert.equal(normalizeReading('3and'),'’and');assert.equal(normalizeReading('7abiibi'),'habiibi');
  for(const bad of ['9albi','8aal','عمري','ʿomri!','','  ','omri.','x'.repeat(65),'ß',null])assert.equal(normalizeReading(bad),null,bad);
  const fails=[
    reply(doc,'tunisian',readings),
    reply(doc,'egyptian',{...readings,u2:['inta','9omri','ya']}),
    good.replace('"w3":"ya"}','"w3":"ya","w4":"x"}'),
    JSON.stringify({dialect:'egyptian',lines:{u1:{w1:'x'}}}),
    good.replace('{"dialect"','{"dialect":"gulf","dialect"'),
  ];
  for(const text of fails)assert.throws(()=>parseReadings(text,doc),/invalid_reading_response|duplicate_json_fields/,text);
});
test('the annotation covers every grapheme, joins word readings into the line and satisfies the contract',()=>{
  const doc=arabicDoc(lines),profile=profileFor('ar-latin');
  assert.equal(profile.engineVersion,ARABIC_READING_ENGINE);assert.equal(profile.generated,true);
  const annotation=arabicAnnotation(doc,profile,'c'.repeat(64),{dialect:'egyptian',readings});
  assert.deepEqual(validateSchema(schema,annotation),[]);
  assert.deepEqual(annotation.lines.map(l=>l.text),['’albi ma’aak fi koll makaan','inta ’omri ya baby','ya habiibi, khalliik gambi','keep it','’albi ma’aak fi koll makaan']);
  assert.equal(annotation.dialect,'egyptian');
  for(const [line,occurrence] of annotation.lines.map((l,i)=>[l,doc.structure.occurrences[i]])) {
    const parts=Array.from(new Intl.Segmenter('und',{granularity:'grapheme'}).segment(occurrence.lyricText),x=>x.segment);
    assert.equal(line.segments.map(s=>s.source).join(''),occurrence.lyricText);
    for(const s of line.segments)assert.equal(parts.slice(s.lower,s.upper).join(''),s.source);
  }
  // A tapped word has its own reading; a Latin-only line has none.
  assert.deepEqual(annotation.lines[2].segments.find(s=>s.source==='حبيبيييي'),{lower:3,upper:11,source:'حبيبيييي',reading:'habiibi',aid:'habiibi',status:'resolved'});
  assert.ok(annotation.lines[3].segments.every(s=>s.status==='verbatim'));
  assert.equal(annotation.readingRevision,arabicAnnotation(doc,profile,'d'.repeat(64),{dialect:'egyptian',readings}).readingRevision);
  assert.notEqual(annotation.readingRevision,arabicAnnotation(doc,profile,'c'.repeat(64),{dialect:'levantine',readings}).readingRevision);
});
test('generation sends the frozen request and parses the provider reply with the production parser',async()=>{
  const doc=arabicDoc(lines),body=readingRequest(doc),sent=[];
  const fetchFn=async(url,init)=>{sent.push(JSON.parse(init.body));return new Response(JSON.stringify({model:body.model,service_tier:'default',status:'completed',
    usage:{input_tokens:1000,output_tokens:2000},output:[{type:'message',content:[{type:'output_text',text:reply(doc,'egyptian',readings)}]}]}));};
  const result=await generateArabicReadings(doc,{apiKey:'test',fetchFn});
  assert.deepEqual(sent[0],body);assert.equal(result.content.dialect,'egyptian');assert.equal(result.actualMicros,112500);
  const broken=async()=>new Response(JSON.stringify({model:body.model,service_tier:'default',status:'completed',usage:{input_tokens:1,output_tokens:1},
    output:[{type:'message',content:[{type:'output_text',text:'{"dialect":"egyptian","lines":{}}'}]}]}));
  await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:broken}),e=>e.code==='invalid_reading_response'&&e.actualMicros===63);
  await assert.rejects(generateArabicReadings(doc,{fetchFn}),/generation_not_configured/);
});

test('a long song is read in parallel parts that each see the whole song; spend and variety are merged',async()=>{
  // Seven distinct lines of 12 words: parts of 60 words hold five lines, then two.
  const words=['قلب','حب','نور','ليل','عين','بحر','ورد','شمس','قمر','نجم','درب','باب'];
  const long=Array.from({length:7},(_,i)=>words.map(w=>w+'ي'.repeat(i)).join(' '));
  const doc=arabicDoc([...long,long[0]]);
  assert.deepEqual(readingParts(doc).map(part=>part.map(u=>u.id)),[['u1','u2','u3','u4','u5'],['u6','u7']]);
  assert.equal(readingRequests(arabicDoc(lines)).length,1);
  assert.deepEqual(readingRequests(arabicDoc(lines))[0],readingRequest(arabicDoc(lines)));
  const bodies=readingRequests(doc);
  assert.equal(bodies.length,2);
  const second=JSON.parse(bodies[1].input[0].content);
  assert.deepEqual(second.song,long);assert.deepEqual(second.lines.map(l=>l.id),['u6','u7']);
  assert.deepEqual(bodies[1].text.format.schema.properties.lines.required,['u6','u7']);
  assert.match(bodies[1].instructions,/one part of a long song/);assert.doesNotMatch(readingRequest(arabicDoc(lines)).instructions,/one part/);
  assert.equal(bodies[1].max_output_tokens,2000+40*24);
  const answer=(body,dialect='levantine')=>{
    const ids=body.text.format.schema.properties.lines.required;
    return {dialect,lines:Object.fromEntries(ids.map(id=>[id,Object.fromEntries(Array.from({length:12},(_,i)=>[`w${i+1}`,`k${'abcdefg'[id.slice(1)-1]}`]))]))};
  };
  const reply=(body,{dialect,text,model=body.model,status=200,usage={input_tokens:100,output_tokens:100}}={})=>new Response(JSON.stringify(status===200?
    {model,service_tier:'default',status:'completed',id:`r${body.text.format.schema.properties.lines.required[0]}`,usage,
      output:[{type:'message',content:[{type:'output_text',text:text??JSON.stringify(answer(body,dialect))}]}]}:{error:{type:'rate_limit',message:'slow down'}}),{status});
  const headers=[];
  const fetchFn=async(url,init)=>{headers.push(init.headers['X-Client-Request-Id']);return reply(JSON.parse(init.body));};
  const result=await generateArabicReadings(doc,{apiKey:'test',fetchFn,clientRequestIDs:['c1','c2']});
  assert.deepEqual(headers.sort(),['c1','c2']);
  assert.equal(result.content.dialect,'levantine');
  assert.deepEqual(Object.keys(result.content.readings),['u1','u2','u3','u4','u5','u6','u7']);
  assert.equal(result.actualMicros,2*(100*12.5+100*50));
  // Each part's response and spend is kept for reconciliation.
  assert.deepEqual(result.parts,[{part:1,clientRequestID:'c1',responseID:'ru1',micros:6250,code:null},{part:2,clientRequestID:'c2',responseID:'ru6',micros:6250,code:null}]);
  const annotation=arabicAnnotation(doc,profileFor('ar-latin'),'e'.repeat(64),result.content);
  assert.equal(annotation.lines[6].text,Array(12).fill('kg').join(' '));
  // A part is chosen by the first line it reads; `second` answers the part that starts at u6.
  const split=second=>async(url,init)=>{const body=JSON.parse(init.body);
    return body.text.format.schema.properties.lines.required[0]==='u6'?second(body):reply(body);};
  // Parts that choose different varieties fail the song; the spend of both still counts.
  await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:split(body=>reply(body,{dialect:'egyptian'}))}),
    e=>e.code==='invalid_reading_response'&&e.detail==='dialect levantine/egyptian'&&e.actualMicros===2*6250&&e.parts.length===2);
  // One part failing fails the song, and its spend still counts.
  await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:split(body=>reply(body,{text:'{}'}))}),
    e=>e.code==='invalid_reading_response'&&e.actualMicros===2*6250&&e.parts[1].code==='invalid_reading_response'&&e.parts[0].code===null);
  // A billing safety signal from any part wins over an earlier part's ordinary failure, in either order.
  const changed=body=>reply(body,{model:'gpt-6-luna'}),broken=body=>reply(body,{text:'{}'});
  for(const [first,second] of [[broken,changed],[changed,broken]]) {
    const fetchFn=async(url,init)=>{const body=JSON.parse(init.body);
      return (body.text.format.schema.properties.lines.required[0]==='u6'?second:first)(body);};
    await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn}),e=>e.code==='provider_configuration_changed');
  }
  // A rate-limited part is not a configuration change and was not billed; a server error may have been.
  await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:split(body=>reply(body,{status:429}))}),
    e=>e.code==='provider_unavailable'&&e.actualMicros===6250&&e.parts[1].micros===0);
  // A rejected key or a missing model is a configuration fault, settled at no cost.
  for(const status of [401,403,404])
    await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:split(body=>reply(body,{status}))}),
      e=>e.code==='provider_configuration_changed'&&e.actualMicros===6250);
  // A timeout or a server error may have run: its spend is unknown.
  for(const status of [408,500])
    await assert.rejects(generateArabicReadings(doc,{apiKey:'test',fetchFn:split(body=>reply(body,{status}))}),
      e=>e.code==='provider_unavailable'&&e.actualMicros===null&&e.parts[1].micros===null);
});
