import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateSchema} from './schema-validator.js';
import {preparedRequest} from '../../api/utils/prepared-editions/service.js';
import {bundle} from '../helpers/prepared-edition.js';
const request=JSON.parse(await readFile(new URL('../../contracts/prepared-edition-request.schema.json',import.meta.url))),response=JSON.parse(await readFile(new URL('../../contracts/prepared-edition-response.schema.json',import.meta.url)));
test('additive prepared wire matches explicit request/response contracts and ordinary public UUID revisions',async()=>{
 const b=bundle(),row={bundle:b,generation:'1',state:'published'},store={all:async()=>[row],edition:async()=>row,lookup:async()=>row};
 for(const input of [{action:'prepared_starters',languages:['cmn']},{action:'prepared_lookup',variant:b.variants[0],use:'read'},
  {action:'prepared_grant',editionID:b.editionID,generation:'1',use:'read'},
  {action:'prepared_grant',editionID:b.editionID,generation:'1',use:'read',reuseArtifacts:true},
  {action:'prepared_artifact',editionID:b.editionID,generation:'1',use:'play',variant:b.variants[0],artifactID:b.artifacts[0].id}]){
  assert.deepEqual(validateSchema(request,input),[]);assert.deepEqual(validateSchema(response,{version:1,...await preparedRequest(input,{store})}),[]);
 }
 for(const a of b.artifacts){
  if(['translation','batch','explanation'].includes(a.kind))assert.match(a.content.id,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  if(['document','manifest'].includes(a.kind))assert.deepEqual(a.selector,{});
 }
 assert.deepEqual(validateSchema(response,{version:1,...await preparedRequest({action:'prepared_lookup',variant:b.variants[0],use:'read'},{store:{lookup:async()=>null}})}),[]);
});
test('list omits an older summary whose every exact mapping has been superseded',async()=>{
 const b=bundle(),old={bundle:{...b,editionID:'a'.repeat(64)},generation:'1',state:'published'},current={bundle:b,generation:'2',state:'published'};
 const result=await preparedRequest({action:'prepared_starters',languages:['cmn']},{store:{all:async()=>[current,old]}});
 assert.equal(result.preparedStarters[0].songs.length,1);assert.equal(result.preparedStarters[0].songs[0].editionID,b.editionID);
});
test('published document artifact satisfies ordinary music response contract required by native decoding',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../contracts/music-romanize-success.schema.json',import.meta.url))),b=bundle();
 const row={bundle:b,generation:'1',state:'published'},document=b.artifacts.find(a=>a.kind==='document');
 const body=await preparedRequest({action:'prepared_artifact',editionID:b.editionID,generation:'1',use:'read',artifactID:document.id},{store:{edition:async()=>row}});
 assert.deepEqual(validateSchema(schema,body.artifact.content.response),[]);
});
test('licensed readings have a distinct request and response identity',async()=>{
 const {licensedReadingFixture}=await import('../helpers/licensed-reading.js');
 await assert.rejects(licensedReadingFixture(undefined,{provisional:true}),{code:'licensed_reading_source_changed'});
 const b=await licensedReadingFixture(),row={bundle:b,generation:'1',state:'published'};
 const input={action:'prepared_reading',songID:b.songID},store={lookupReading:async()=>row};
 const result={version:1,...await preparedRequest(input,{store})};
 assert.deepEqual(validateSchema(request,input),[]);
 assert.deepEqual(validateSchema(response,result),[]);
 assert.deepEqual(result.edition.variants,[]);
 assert.equal(result.edition.recordingHash,b.recordingHash);
 assert.equal(result.grant.use,'read');
 assert.equal(result.edition.documentVariant,undefined);
 await assert.rejects(preparedRequest({...input,variant:bundle().variants[0]},{store}),{code:'invalid_request'});
 await assert.rejects(preparedRequest({...input,songID:'licensed-extra/path'},{store}),{code:'invalid_request'});
 const {validateBundle,editionIdentity,artifact}=await import('../../api/utils/prepared-editions/core.js');
 const document=b.artifacts.find(a=>a.kind==='document');
 const rejectsChange=change=>{
  const tampered=structuredClone(b);change(tampered);
  tampered.editionID=editionIdentity(tampered);
  assert.throws(()=>validateBundle(tampered),{code:'invalid_publication'});
 };
 rejectsChange(x=>{x.uses.push('play');});
 rejectsChange(x=>{x.variants.push(bundle().variants[0]);});
 rejectsChange(x=>{x.recordingHash='f'.repeat(64);});
 rejectsChange(x=>{
  const timed=structuredClone(document.content);
  timed.response.lines[0].timestamp=1;
  x.artifacts[x.artifacts.findIndex(a=>a.kind==='document')]=artifact('document',timed);
 });
});
