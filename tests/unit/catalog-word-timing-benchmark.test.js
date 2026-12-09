import test from 'node:test';
import assert from 'node:assert/strict';
import {runCatalogBenchmark,coverageGate,lineTimingGate,selectCatalogCases,diagnosticProviders,summarizeResponse} from '../../scripts/benchmark-catalog-word-timing.mjs';
const sentinel='Invented lyric sentinel';
const request={catalog_id:'123',artist:'Synthetic',title:'Synthetic',duration:30};
const response={song:{id:42,duration:30},quality:{synced:true},metadata:{source:'NeteaseAPI',lyric_timing:{version:1,provider:'appleMusic',recordingID:'123',source:'netease:42:yrc',revision:'a'.repeat(64)}},
 lines:[{original:sentinel,timestamp:1,vocalTiming:{end:2,segments:[{text:sentinel,utf16Start:0,utf16Length:sentinel.length,start:1,end:2}]}}]};
const mode=(id,body,status=200)=>({id,createService:()=>async(_,res)=>res.status(status).json(body)});
test('line timing gate requires every exact bound attempt without claiming measured words',async()=>{
 const {readFile}=await import('node:fs/promises');
 const corpus=JSON.parse(await readFile(new URL('../../docs/research/artist-discovery-corpus.json',import.meta.url),'utf8'));
 assert.equal(corpus.cases[0].request.recording.item_id,'0n7Ij8XEDfYYFRgBQjNjnf');assert.equal(corpus.cases[0].availabilityEvidence,undefined);
 assert.ok(corpus.cases.some(c=>c.request.recording.metadata.observation==='app_remote'&&c.request.recording.metadata.artist_ids?.length===1));
 const rows=corpus.cases.map(c=>({mode:'candidate',caseID:c.caseID,run:1,status:200,summary:{lineTimed:true,recordingVerified:true,synchronizationEligible:true,cues:0}}));
 const report={runs:1,results:rows};assert.equal(lineTimingGate(report,corpus,1).passed,true);
 for(const at of rows.keys())for(const change of [{status:504},{summary:{...rows[at].summary,recordingVerified:false}},{summary:{...rows[at].summary,synchronizationEligible:false}}])
  assert.equal(lineTimingGate({...report,results:rows.map((row,index)=>index===at?{...row,...change}:row)},corpus,1).passed,false);
 assert.throws(()=>lineTimingGate({...report,results:rows.slice(1)},corpus,1),/invalid_line_timing_gate/);
 assert.throws(()=>lineTimingGate({...report,results:[]},corpus,1),/invalid_line_timing_gate/);
 const workflow=await readFile(new URL('../../.github/workflows/measured-timing-coverage.yml',import.meta.url),'utf8');assert.match(workflow,/--minimum-line-timed-rate 1/);
});
test('benchmark distinguishes script fallback without retaining lyric bodies',()=>{
 const target={...request,title:'紅日'};
 assert.equal(summarizeResponse(response,target).scriptFit,-1);
 assert.equal(summarizeResponse({...response,lines:[{original:'這是測試文字'}]},target).scriptFit,1);
});
test('isolated discovery diagnostics retain provider eligibility and cannot select another provider',()=>{
 const net={name:'NeteaseAPI'},qq={name:'QQMusicAPI'},lrc={name:'LRCAPI'};
 const available=script=>script==='zh'?[net,qq,lrc]:[qq,lrc];
 assert.deepEqual(diagnosticProviders(available,'netease')('zh'),[net]);
 assert.deepEqual(diagnosticProviders(available,'netease')('en'),[]);
 assert.deepEqual(diagnosticProviders(available,'lrclib')('en'),[lrc]);
 assert.throws(()=>diagnosticProviders(available,'spotify'),/invalid_diagnostic_provider/);
});
test('explicit live subsets cannot silently omit an unknown or duplicate requested case',()=>{
 const corpus={limitations:[],cases:[{caseID:'a'},{caseID:'b'},{caseID:'c'}]};
 assert.deepEqual(selectCatalogCases(corpus,['c','a']).cases.map(row=>row.caseID),['a','c']);
 assert.ok(selectCatalogCases(corpus,['a']).limitations.at(-1).includes('1 of 3'));
 for(const ids of [[],['a','unknown'],['a','a']])assert.throws(()=>selectCatalogCases(corpus,ids),/invalid_case_selection/);
 assert.equal(corpus.cases.length,3);
});
test('catalog benchmark counts exact bound words separately from readable and observed availability',async()=>{
 const corpus={version:1,limitations:[],cases:[{caseID:'invented',platform:'apple',request}]};
 const line=structuredClone(response);delete line.metadata.lyric_timing;delete line.lines[0].vocalTiming;
 const report=await runCatalogBenchmark({corpus,modes:[mode('before',line),mode('after',response)]});
 assert.equal(report.aggregate.before.readable,1);assert.equal(report.aggregate.before.completeMeasured,0);
 assert.equal(report.aggregate.after.completeMeasured,1);assert.equal(report.aggregate.before.observedAvailableAttempts,1);
 assert.equal(JSON.stringify(report).includes(sentinel),false);
 const wrong=structuredClone(response);wrong.metadata.lyric_timing.recordingID='124';
 const rejected=await runCatalogBenchmark({corpus,modes:[mode('wrong',wrong),mode('offline',{error:sentinel},502)]});
 assert.deepEqual(rejected.observedAvailableCaseIDs,[]);assert.equal(JSON.stringify(rejected).includes(sentinel),false);
});

test('catalog sample retains both catalogs and every exact reported Spotify recording',async()=>{
 const {readFile}=await import('node:fs/promises');
 const corpus=JSON.parse(await readFile(new URL('../../docs/research/measured-discovery-corpus.json',import.meta.url),'utf8'));
 assert.ok(corpus.cases.filter(c=>c.platform==='apple').length>=12);
 assert.ok(corpus.cases.filter(c=>c.platform==='spotify').length>=10);
 for(const id of ['46fURCnWErjFdNM2yBJ2c8','56UzFYxgkvxU188BsCKBOc','2wzXhxWPX0aODraKNXoJYY','7BYMjh3vWnHU4IFyfZdIDO','7mubQiRZ1Q94ZN3zCrNbzn','5WD10VSuBAm2YxnaiqQ3eA','7dIi9GxNOaCJ75ZDLIQo70'])assert.ok(corpus.cases.some(c=>c.request.recording?.item_id===id));
});

test('both live cohorts retain the reported 聽海 App Remote request with its observed artist ID',async()=>{
 const {readFile}=await import('node:fs/promises');
 for(const file of ['measured-discovery-corpus.json','source-positive-word-timing-corpus.json']) {
  const corpus=JSON.parse(await readFile(new URL('../../docs/research/'+file,import.meta.url),'utf8'));
  const rows=corpus.cases.filter(c=>c.caseID==='spotify-5WD10VSuBAm2YxnaiqQ3eA-native');
  assert.equal(rows.length,1);
  const m=rows[0].request.recording.metadata;
  assert.equal(m.observation,'app_remote');assert.equal(m.artists_complete,false);
  assert.deepEqual(m.artists,['A-Mei Chang']);assert.deepEqual(m.artist_ids,['6noxsCszBEEK04kCehugOp']);
  assert.equal(rows[0].availabilityEvidence.source.itemID,'327584');assert.equal(rows[0].request.source_hint,undefined);
 }
});

test('larger live sweeps bound case concurrency without dropping or duplicating requests',async()=>{
 let active=0,peak=0,calls=0;
 const service={id:'fixture',createService:()=>async(_,res)=>{calls++;peak=Math.max(peak,++active);await new Promise(r=>setImmediate(r));active--;res.json(response);}};
 const corpus={version:1,limitations:[],cases:Array.from({length:7},(_,i)=>({caseID:'case-'+i,platform:'apple',request}))};
 const report=await runCatalogBenchmark({corpus,modes:[service],concurrency:2});
 assert.equal(calls,7);assert.equal(peak,2);assert.equal(report.results.length,7);
 assert.equal(report.aggregate.fixture.completeMeasured,7);
 await assert.rejects(runCatalogBenchmark({corpus,modes:[service],concurrency:3}),/invalid_benchmark/);
});

test('both live cohorts retain the exact source-positive empty-duplicate report without routing hints',async()=>{
 const {readFile}=await import('node:fs/promises');
 for(const file of ['measured-discovery-corpus.json','source-positive-word-timing-corpus.json']) {
  const corpus=JSON.parse(await readFile(new URL('../../docs/research/'+file,import.meta.url),'utf8'));
  const rows=corpus.cases.filter(c=>c.caseID==='apple-1455596862-empty-duplicate');
  assert.equal(rows.length,1);
  assert.equal(rows[0].request.catalog_id,'1455596862');
  assert.equal(rows[0].availabilityEvidence.source.itemID,'1875149452');
  assert.equal(rows[0].request.source_hint,undefined);
  assert.equal(rows[0].request.music_platform,undefined);
 }
});

test('both live cohorts retain the two reported Spotify regressions with exact frozen requests',async()=>{
 const {readFile}=await import('node:fs/promises');
 const fixture=JSON.parse(await readFile(new URL('../fixtures/reported-spotify-recovery.json',import.meta.url),'utf8'));
 for(const file of ['measured-discovery-corpus.json','source-positive-word-timing-corpus.json']) {
  const corpus=JSON.parse(await readFile(new URL('../../docs/research/'+file,import.meta.url),'utf8'));
  for(const reported of [fixture.duet,fixture.ensemble]) {
   const rows=corpus.cases.filter(c=>c.request.recording?.item_id===reported.recording.item_id);
   assert.equal(rows.length,1);assert.deepEqual(rows[0].request.recording,reported.recording);
   assert.equal(rows[0].availabilityEvidence.source.itemID,String(reported.source.id));
   assert.equal(rows[0].request.source_hint,undefined);
  }
 }
 const workflow=await readFile(new URL('../../.github/workflows/measured-timing-coverage.yml',import.meta.url),'utf8');
 const step=workflow.split('- name: Require complete timing for both reported Spotify regressions')[1]?.split('- uses:')[0];
 assert.ok(step);assert.ok(step.includes('--case-ids '+[fixture.duet,fixture.ensemble].map(row=>'spotify-'+row.recording.item_id).join(',')));
 assert.match(step,/--minimum-available-rate 1(?:\s|$)/u);
});

test('frozen availability evidence retains a failed counterpart in the coverage denominator',async()=>{
 const corpus={version:1,limitations:[],cases:[{caseID:'eligible-miss',platform:'apple',request,availabilityEvidence:{fromCaseID:'prior-source-positive'}}]};
 const report=await runCatalogBenchmark({corpus,modes:[mode('candidate',{},504)]});
 assert.equal(report.aggregate.candidate.completeMeasured,0);
 assert.equal(report.aggregate.candidate.observedAvailableAttempts,1);
 assert.deepEqual(report.observedAvailableCaseIDs,['eligible-miss']);
});

test('availability gate rejects missing attempts and keeps every eligible miss in its threshold',()=>{
 const corpus={cases:Array.from({length:107},()=>({availabilityEvidence:{fromCaseID:'frozen-source'}}))};
 const report={runs:1,aggregate:{candidate:{attempts:107,observedAvailableAttempts:107,completeMeasured:106}}};
 assert.equal(coverageGate(report,corpus,.99).passed,true);
 assert.equal(coverageGate(report,corpus,1).passed,false);
 assert.equal(coverageGate(report,corpus,.99).rate,106/107);
 assert.throws(()=>coverageGate({...report,aggregate:{candidate:{...report.aggregate.candidate,attempts:106}}},corpus,.99),/invalid_coverage_gate/);
 assert.throws(()=>coverageGate(report,{cases:[{}]},.99),/invalid_coverage_gate/);
 assert.throws(()=>coverageGate(report,corpus,NaN),/invalid_coverage_gate/);
});
