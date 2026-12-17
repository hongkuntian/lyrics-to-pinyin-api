import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSharedPreparedHandler} from '../../api/shared-prepared-content.js';
import {sharedPreparedReader,readPreparedContent} from '../../api/utils/prepared-editions/shared.js';
const url='https://published.example/api/shared-prepared-content', token='a'.repeat(64);
const qa={LYRICA_STORE_ENVIRONMENT:'Sandbox',LYRICA_SHARED_PREPARED_URL:url,LYRICA_SHARED_PREPARED_TOKEN:token};
const prod={LYRICA_STORE_ENVIRONMENT:'Production',LYRICA_SHARED_PREPARED_TOKEN:token};
const request={action:'prepared_starters',languages:['cmn']};
const empty={preparedStarters:[{language:'cmn',songs:[]}]};

function capture(){
 return {headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;}};
}
test('published-content route is off in Sandbox and never reads for an invalid service token',async()=>{
 let reads=0;
 const store={all:async()=>{reads++;return [];}};
 for(const [env,credential,status] of [[qa,token,404],[{},token,404],[prod,'wrong',401],[prod,token,200]]){
  const res=capture();
  await createSharedPreparedHandler({env,store})({method:'POST',headers:{authorization:'Bearer '+credential},body:request},res);
  assert.equal(res.code,status);
 }
 assert.equal(reads,1);
 const res=capture();
 await createSharedPreparedHandler({env:prod,store})({method:'POST',headers:{authorization:'Bearer '+token},body:{action:'delete'}},res);
 assert.equal(res.code,400);
 assert.equal(reads,1);
});
test('Sandbox reader uses its configured origin without following redirects and preserves withdrawal',async()=>{
 let calls=0;
 const reader=sharedPreparedReader(qa,async(input,options)=>{
  calls++;assert.equal(input,url);assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer '+token);
  assert.deepEqual(JSON.parse(options.body),request);
  return Response.json({version:1,code:'prepared_unavailable'},{status:404});
 });
 assert.equal(sharedPreparedReader(prod),null);
 await assert.rejects(reader(request),{code:'prepared_unavailable',status:404});
 assert.equal(calls,1);
});
test('local snapshot stays authoritative and missing content uses the configured reader',async()=>{
 let local=false, remote=0;
 const store={all:async()=>[], edition:async()=>local?{state:'withdrawn',bundle:{rights:{expiresAt:'2099-01-01',worldwide:true}}}:null};
 const read=async()=>{remote++;return empty;};
 assert.deepEqual(await readPreparedContent(request,{store,read}),empty);
 const artifact={action:'prepared_grant',editionID:'a'.repeat(64),generation:'1',use:'read'};
 assert.deepEqual(await readPreparedContent(artifact,{store,read}),empty);
 local=true;
 await assert.rejects(readPreparedContent(artifact,{store,read}),{code:'prepared_unavailable'});
 assert.equal(remote,2);
});
test('large word indexes cross the sandbox bridge only for grant and lookup',async()=>{
 // The largest measured starter index exceeds 3 MB before JSON wrapping.
 const reader=sharedPreparedReader(qa,async()=>Response.json({version:1,state:'ready',artifacts:['x'.repeat(3_067_073)]}));
 for(const action of ['prepared_grant','prepared_lookup'])assert.equal((await reader({action})).artifacts.length,1);
 await assert.rejects(reader({action:'prepared_artifact'}),{code:'prepared_content_unavailable'});
 const oversized=sharedPreparedReader(qa,async()=>Response.json({version:1,state:'ready',artifacts:['x'.repeat(4_000_000)]}));
 await assert.rejects(oversized({action:'prepared_grant'}),{code:'prepared_content_unavailable'});
});

test('Sandbox lean renewal retries an older publisher but never retries a denial',async()=>{
 const legacy={action:'prepared_grant',editionID:'a'.repeat(64),generation:'1',use:'read'};
 const lean={...legacy,reuseArtifacts:true};
 const requests=[];
 const reader=sharedPreparedReader(qa,async(_,options)=>{
  const input=JSON.parse(options.body);requests.push(input);
  return input.reuseArtifacts?Response.json({version:1,code:'invalid_request'},{status:400}):
   Response.json({version:1,state:'ready',artifacts:[]});
 });
 assert.deepEqual(await reader(lean),{state:'ready',artifacts:[]});
 assert.deepEqual(requests,[lean,legacy]);
 let attempts=0;
 const denied=sharedPreparedReader(qa,async()=>{
  attempts++;
  return Response.json({version:1,code:'publication_changed'},{status:409});
 });
 await assert.rejects(denied(lean),{code:'publication_changed'});
 assert.equal(attempts,1);
});

test('Sandbox compact first open retries an older publisher in full but never retries a denial',async()=>{
 for(const legacy of [{action:'prepared_lookup',variant:{provider:'apple',catalogID:'1',storefront:'ca'},use:'read'},
  {action:'prepared_reading',songID:'licensed-test'},{action:'prepared_grant',editionID:'a'.repeat(64),generation:'1',use:'read'}]){
  const lean={...legacy,artifactIndex:'action-sha256-1'},requests=[];
  const reader=sharedPreparedReader(qa,async(_,options)=>{
   const input=JSON.parse(options.body);requests.push(input);
   return input.artifactIndex?Response.json({version:1,code:'invalid_request'},{status:400}):Response.json({version:1,state:'ready',artifacts:[]});
  });
  assert.deepEqual(await reader(lean),{state:'ready',artifacts:[]});
  assert.deepEqual(requests,[lean,legacy]);
  let attempts=0;
  const denied=sharedPreparedReader(qa,async()=>{attempts++;return Response.json({version:1,code:'prepared_unavailable'},{status:404});});
  await assert.rejects(denied(lean),{code:'prepared_unavailable'});
  assert.equal(attempts,1);
 }
 // A malformed request without the opt-in is not retried.
 let attempts=0;
 const reader=sharedPreparedReader(qa,async()=>{attempts++;return Response.json({version:1,code:'invalid_request'},{status:400});});
 await assert.rejects(reader({action:'prepared_lookup',use:'read'}),{code:'prepared_content_unavailable'});
 assert.equal(attempts,1);
});
