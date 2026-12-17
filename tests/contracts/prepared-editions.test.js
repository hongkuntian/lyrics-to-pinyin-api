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
test('compact first-open listings match the contracts beside the full ones they replace',async()=>{
 const {buildArtifactIndex}=await import('../../api/utils/prepared-editions/artifact-index.js');
 const {descriptors}=await import('../../api/utils/prepared-editions/core.js');
 const b=bundle(),row={bundle:b,generation:'1',state:'published'},artifactIndex=buildArtifactIndex(b,descriptors(b));
 assert.ok(artifactIndex);
 const compactRow={...row,artifactIndex,bundle:{...b,artifacts:undefined}};
 const opt={artifactIndex:'action-sha256-1'};
 for(const [input,store] of [
  [{action:'prepared_lookup',variant:b.variants[0],use:'read',...opt},{lookup:async(_,o)=>o?.index?compactRow:row}],
  [{action:'prepared_grant',editionID:b.editionID,generation:'1',use:'read',...opt},{editionListing:async()=>compactRow,lookup:async()=>row}],
  // A stored listing is optional: the same opt-in can be answered in full.
  [{action:'prepared_grant',editionID:b.editionID,generation:'1',use:'read',...opt},{editionListing:async()=>row,lookup:async()=>row}]]){
  assert.deepEqual(validateSchema(request,input),[]);
  const result=await preparedRequest(input,{store});
  assert.deepEqual(validateSchema(response,{version:1,...result}),[]);
  assert.equal(Object.hasOwn(result,'artifacts')+Object.hasOwn(result,'artifactIndex'),1);
 }
 // The schema refuses a listing shape the native decoder would not accept.
 assert.notDeepEqual(validateSchema(response,{version:1,state:'ready',grant:{editionID:b.editionID,generation:'1',documentID:b.documentID,sourceHash:b.sourceHash,use:'read',onlineRequired:true,expiresAt:'x'},
  artifactIndex:{...artifactIndex,translations:[{id:'a'.repeat(64),kind:'batch',selector:{}}]}}),[]);
});
test('a ready grant or lookup reply carries exactly one listing answer',async()=>{
 const {buildArtifactIndex}=await import('../../api/utils/prepared-editions/artifact-index.js');
 const {descriptors}=await import('../../api/utils/prepared-editions/core.js');
 const b=bundle(),row={bundle:b,generation:'1',state:'published'},artifactIndex=buildArtifactIndex(b,descriptors(b));
 const store={edition:async()=>row,lookup:async()=>row},grant={action:'prepared_grant',editionID:b.editionID,generation:'1',use:'read'};
 const full={version:1,...await preparedRequest(grant,{store})},lean={version:1,...await preparedRequest({...grant,reuseArtifacts:true},{store})};
 const lookup={version:1,...await preparedRequest({action:'prepared_lookup',variant:b.variants[0],use:'read'},{store})};
 for(const valid of [full,lean,{...lean,artifactsUnchanged:undefined,artifactIndex},lookup,{...lookup,artifacts:undefined,artifactIndex}]){
  const reply=Object.fromEntries(Object.entries(valid).filter(([,v])=>v!==undefined));
  assert.deepEqual(validateSchema(response,reply),[],JSON.stringify(Object.keys(reply)));
 }
 const {artifacts,...noListing}=full,{artifacts:_,...lookupWithout}=lookup;
 for(const invalid of [noListing,{...full,artifactsUnchanged:true},{...full,artifactIndex},{...lean,artifactIndex},lookupWithout,{...lookup,artifactIndex}])
  assert.notDeepEqual(validateSchema(response,invalid),[],JSON.stringify(Object.keys(invalid)));
 // A lookup names its recording one way only.
 for(const invalid of [{action:'prepared_lookup',use:'read'},{action:'prepared_lookup',use:'read',variant:b.variants[0],spotify:{}}])
  assert.notDeepEqual(validateSchema(request,invalid),[]);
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
