#!/usr/bin/env node
// Measure first-open listing bytes for reviewed bundles on a local database.
// Publishes each bundle into an in-memory PGlite with every migration, runs
// the real store and service, and reports per edition:
//  - database bytes: the text-protocol size of every column each query returns
//    (what a Neon connection carries, before protocol framing);
//  - API bytes: the serialized reply, raw, gzip and brotli;
//  - that every full-listing descriptor resolves to the same artifact ID in
//    the compact listing.
// Bundles are owner-only inputs; nothing is written unless --corpus is given
// (a private JSONL of the full and compact grant replies, for native tests).
//   node scripts/measure-prepared-listings.mjs --inputs <paths.json> [--corpus <out.jsonl>] [--output <report.json>]
import {readFile,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {gzipSync,brotliCompressSync,constants} from 'node:zlib';
import {PGlite} from '@electric-sql/pglite';
import {migrateLibrary} from './library-migrations.js';
import {PreparedEditionStore} from '../api/utils/prepared-editions/store.js';
import {preparedRequest} from '../api/utils/prepared-editions/service.js';
import {ARTIFACT_INDEX_FORMAT,actionKey} from '../api/utils/prepared-editions/artifact-index.js';

const {values:v}=parseArgs({options:{inputs:{type:'string'},corpus:{type:'string'},output:{type:'string'}}});
if(!v.inputs)throw new Error('inputs_required');
const paths=JSON.parse(await readFile(v.inputs,'utf8'));
const pg=new PGlite();
await migrateLibrary({transaction:fn=>pg.transaction(tx=>fn({query:async(q,args)=>args?tx.query(q,args):(await tx.exec(q)).at(-1)}))});
let trace=null;
const quote=name=>'"'+name.replaceAll('"','""')+'"';
const db={
 query:async(text,args=[])=>{
  const result=await pg.query(text,args);
  if(trace&&/^\s*SELECT/i.test(text)&&result.fields.length){
   const sum=result.fields.map(f=>`coalesce(octet_length(x.${quote(f.name)}::text),0)`).join('+');
   const bytes=(await pg.query(`SELECT coalesce(sum(${sum}),0)::bigint AS bytes FROM (${text}) x`,args)).rows[0].bytes;
   trace.push(Number(bytes));
  }
  return result;
 },
 transaction:fn=>pg.transaction(tx=>fn({query:(q,a)=>tx.query(q,a)}))
};
const store=new PreparedEditionStore(db);
const measure=async input=>{
 trace=[];
 const result=await preparedRequest(input,{store});
 const body=Buffer.from(JSON.stringify({version:1,...result}));
 const read=trace.reduce((a,b)=>a+b,0);trace=null;
 return {result,body,database:read,api:body.length,gzip:gzipSync(body).length,
  brotli:brotliCompressSync(body,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}).length};
};
const rows=[];let head=null,checked=0;
const corpus=[];
for(const path of paths){
 const b=JSON.parse(await readFile(path,'utf8'));
 const published=await store.publish(b,{expectedHead:head});head=published.generation;
 if(!published.artifactIndex)throw new Error('compact_listing_refused:'+b.songID);
 const grant={action:'prepared_grant',editionID:b.editionID,generation:published.generation,use:'read'};
 const lookup={action:'prepared_lookup',variant:b.variants[0],use:'read'};
 const full=await measure(grant),lean=await measure({...grant,artifactIndex:ARTIFACT_INDEX_FORMAT});
 const fullLookup=await measure(lookup),leanLookup=await measure({...lookup,artifactIndex:ARTIFACT_INDEX_FORMAT});
 const renewal=await measure({...grant,reuseArtifacts:true});
 // Equivalence: every full descriptor resolves to its own ID in the compact listing.
 for(const [f,l] of [[full,lean],[fullLookup,leanLookup]]){
  const index=l.result.artifactIndex,raw=Buffer.from(index.entries,'base64'),ids=new Map();
  for(let i=0;i<index.count;i++)ids.set(raw.toString('hex',i*64,i*64+32),raw.toString('hex',i*64+32,i*64+64));
  if(ids.size!==f.result.artifacts.length)throw new Error('count_mismatch:'+b.songID);
  for(const a of f.result.artifacts){if(ids.get(actionKey(a))!==a.id)throw new Error('id_mismatch:'+b.songID);checked++;}
 }
 rows.push({songID:b.songID,artifacts:b.artifacts.length,
  grant:{full:pick(full),compact:pick(lean)},lookup:{full:pick(fullLookup),compact:pick(leanLookup)},renewal:pick(renewal)});
 if(v.corpus)corpus.push(JSON.stringify({songID:b.songID,full:JSON.parse(full.body),compact:JSON.parse(lean.body)}));
}
function pick({database,api,gzip,brotli}){return {database,api,gzip,brotli};}
const median=list=>{const s=[...list].sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const stat=f=>({median:median(rows.map(f)),min:Math.min(...rows.map(f)),max:Math.max(...rows.map(f)),total:rows.reduce((a,r)=>a+f(r),0)});
const summary={editions:rows.length,artifactIDsChecked:checked};
for(const request of ['grant','lookup'])for(const form of ['full','compact'])for(const metric of ['database','api','gzip','brotli'])
 summary[`${request}.${form}.${metric}`]=stat(r=>r[request][form][metric]);
for(const metric of ['database','api'])summary[`renewal.${metric}`]=stat(r=>r.renewal[metric]);
const report={summary,editions:rows};
if(v.corpus)await writeFile(v.corpus,corpus.join('\n')+'\n',{mode:0o600,flag:'wx'});
if(v.output)await writeFile(v.output,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify(summary,null,1));
await pg.close();
