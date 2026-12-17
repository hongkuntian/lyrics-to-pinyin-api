import {verifyReadingAids} from './reading-aids.js';
import {validateBundle,variantKey,publicationExpiry,fail,descriptors as listDescriptors} from './core.js';
import {ARTIFACT_INDEX_FORMAT,buildArtifactIndex,verifiedArtifactIndex} from './artifact-index.js';
const readingKey=songID=>'reading:'+songID;
const DESCRIPTORS="coalesce((SELECT jsonb_agg(a - 'content') FROM jsonb_array_elements(e.bundle->'artifacts') a),'[]'::jsonb)";
// A database without migration 047 serves every edition in full.
const missingIndexTable=error=>error?.code==='42P01';
export class PreparedEditionStore{
 constructor(db){this.db=db;}
 // Summary lists never load protected corpus bodies or historical withdrawn bundles.
 async edition(id,{artifactID=null,descriptors=true}={}){
  const projection=artifactID?`jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a) FROM jsonb_array_elements(e.bundle->'artifacts') a WHERE a->>'id'=$2),'[]'::jsonb))`:
   descriptors?`jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a - 'content') FROM jsonb_array_elements(e.bundle->'artifacts') a),'[]'::jsonb))`:null;
  const artifacts=projection?` || ${projection}`:'';
  return (await this.db.query(`SELECT (e.bundle - 'artifacts' - 'coverage')${artifacts} AS bundle,e.generation::text,e.state FROM prepared_editions e WHERE edition_id=$1`,artifactID?[id,artifactID]:[id])).rows[0]??null;
 }
 // An opted-in first open reads the stored compact listing instead of the
 // descriptors. Descriptors are projected only when no listing is stored, in
 // the same round trip. The returned row carries either a verified
 // `artifactIndex` or `bundle.artifacts`, never both.
 async editionListing(id){
  return this.compactRow('e.edition_id=$1',[id],()=>this.edition(id));
 }
 async lookup(variant,{descriptors=true,index=false}={}){return this.lookupKey(variantKey(variant),descriptors,index);}
 async lookupReading(songID,{descriptors=true,index=false}={}){return this.lookupKey(readingKey(songID),descriptors,index);}
 async lookupKey(key,descriptors=true,index=false){
  const from='prepared_edition_variants v JOIN prepared_editions e ON e.edition_id=v.edition_id',latest='ORDER BY e.generation DESC LIMIT 1';
  if(descriptors&&index)return this.compactRow('v.variant_key=$1',[key],()=>this.lookupKey(key,true),{from,order:latest});
  const artifactProjection=descriptors?" || jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a - 'content') FROM jsonb_array_elements(e.bundle->'artifacts') a),'[]'::jsonb))":"";
  return (await this.db.query(`SELECT (e.bundle - 'artifacts' - 'coverage')${artifactProjection} AS bundle,e.generation::text,e.state FROM ${from} WHERE v.variant_key=$1 ${latest}`,[key])).rows[0]??null;}
 async compactRow(where,args,full,{from='prepared_editions e',order=''}={}){
  let row;
  try{
   row=(await this.db.query(`SELECT (e.bundle - 'artifacts' - 'coverage') AS bundle,e.generation::text,e.state,
    i.artifact_count AS index_count,i.entries AS index_entries,i.translations AS index_translations,
    CASE WHEN i.edition_id IS NULL THEN ${DESCRIPTORS} END AS descriptors
    FROM ${from} LEFT JOIN prepared_edition_indexes i ON i.edition_id=e.edition_id AND i.format='${ARTIFACT_INDEX_FORMAT}'
    WHERE ${where} ${order}`,args)).rows[0]??null;
  }catch(error){if(missingIndexTable(error))return full();throw error;}
  if(!row)return null;
  const {index_count:count,index_entries:entries,index_translations:translations,descriptors,...value}=row;
  if(descriptors)return {...value,bundle:{...value.bundle,artifacts:descriptors}};
  const artifactIndex=verifiedArtifactIndex(value.bundle,{format:ARTIFACT_INDEX_FORMAT,count,entries,translations});
  // A listing that does not match its edition is ignored, never served.
  return artifactIndex?{...value,artifactIndex}:full();
 }
 async all(){return (await this.db.query(`SELECT e.bundle - 'artifacts' - 'coverage' AS bundle,e.generation::text,e.state FROM prepared_editions e
  WHERE e.state='published' AND EXISTS (SELECT 1 FROM prepared_edition_variants v WHERE v.edition_id=e.edition_id AND v.variant_key NOT LIKE 'reading:%')
  ORDER BY e.generation DESC`)).rows;}
 // Serialized, compare-and-swap publication/withdrawal. Never expose through HTTP.
 async publish(bundle,{expectedGeneration=null,expectedHead=null}={}){
  validateBundle(bundle);
  await verifyReadingAids(bundle.artifacts.find(a=>a.kind==='document').content);
  if(publicationExpiry(bundle.rights)<=Date.now())fail('rights_expired',409);
  return this.db.transaction(async db=>{
   await db.query('SELECT pg_advisory_xact_lock(71309,41)');
   const head=(await db.query('SELECT max(generation)::text AS generation FROM prepared_editions')).rows[0]?.generation??null;
   if(head!==expectedHead)fail('publication_changed',409);
   const current=(await db.query('SELECT generation::text FROM prepared_editions WHERE edition_id=$1 FOR UPDATE',[bundle.editionID])).rows[0];
   if((current?.generation??null)!==expectedGeneration)fail('publication_changed',409);
   // Source replacement withdraws every former edition sharing any exact mapping.
   const keys=bundle.recordingHash?[readingKey(bundle.songID)]:bundle.variants.map(variantKey);
   for(const key of keys)await db.query(`UPDATE prepared_editions SET state='withdrawn',generation=nextval('prepared_publication_generation'),updated_at=now() WHERE edition_id<>$1 AND edition_id IN (SELECT edition_id FROM prepared_edition_variants WHERE variant_key=$2) AND state='published'`,[bundle.editionID,key]);
   const row=(await db.query(`INSERT INTO prepared_editions(edition_id,bundle,state) VALUES($1,$2,'published') ON CONFLICT(edition_id) DO UPDATE SET bundle=EXCLUDED.bundle,state='published',generation=nextval('prepared_publication_generation'),updated_at=now() RETURNING generation::text`,[bundle.editionID,JSON.stringify(bundle)])).rows[0];
   for(const key of keys)await db.query('INSERT INTO prepared_edition_variants(variant_key,edition_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[key,bundle.editionID]);
   const listing=await saveArtifactIndex(db,bundle,listDescriptors(bundle));
   return {editionID:bundle.editionID,generation:row.generation,state:'published',...(listing?{artifactIndex:listing}:{})};
  });
 }
 async withdraw(id,expectedGeneration){
  return this.db.transaction(async db=>{
   await db.query('SELECT pg_advisory_xact_lock(71309,41)');
   const row=(await db.query(`UPDATE prepared_editions SET state='withdrawn',generation=nextval('prepared_publication_generation'),updated_at=now() WHERE edition_id=$1 AND generation=$2::bigint AND state='published' RETURNING generation::text`,[id,expectedGeneration])).rows[0];
   if(!row)fail('publication_changed',409);return {editionID:id,generation:row.generation,state:'withdrawn'};
  });
 }
 // Owner backfill for editions published before migration 047. Reads each
 // missing edition's descriptors once; a later first open reads the listing.
 async indexEditions(){
  const indexed=[],full=[];
  const ids=(await this.db.query(`SELECT e.edition_id FROM prepared_editions e WHERE e.state='published' AND NOT EXISTS
   (SELECT 1 FROM prepared_edition_indexes i WHERE i.edition_id=e.edition_id AND i.format=$1) ORDER BY e.generation`,[ARTIFACT_INDEX_FORMAT])).rows.map(r=>r.edition_id);
  for(const id of ids){
   const listing=await this.db.transaction(async db=>{
    await db.query('SELECT pg_advisory_xact_lock(71309,41)');
    const row=(await db.query(`SELECT e.bundle->>'editionID' AS "editionID",e.bundle->>'songID' AS "songID",e.bundle->>'documentID' AS "documentID",
     e.bundle->>'sourceHash' AS "sourceHash",${DESCRIPTORS} AS descriptors FROM prepared_editions e WHERE e.edition_id=$1 AND e.state='published'`,[id])).rows[0];
    return row?saveArtifactIndex(db,row,row.descriptors):null;
   });
   (listing?indexed:full).push(listing?{editionID:id,count:listing.count}:{editionID:id});
  }
  return {format:ARTIFACT_INDEX_FORMAT,indexed,full};
 }
}
// Same transaction as the publication. Returns null, and stores nothing, when
// the edition keeps its full listing or the database predates migration 047.
async function saveArtifactIndex(db,edition,items){
 if(!(await db.query("SELECT to_regclass('public.prepared_edition_indexes') IS NOT NULL AS ready")).rows[0]?.ready)return null;
 const listing=buildArtifactIndex(edition,items);
 if(!listing)return null;
 await db.query(`INSERT INTO prepared_edition_indexes(edition_id,format,artifact_count,entries,translations) VALUES($1,$2,$3,$4,$5)
  ON CONFLICT(edition_id,format) DO UPDATE SET artifact_count=EXCLUDED.artifact_count,entries=EXCLUDED.entries,translations=EXCLUDED.translations,created_at=now()`,
  [edition.editionID,listing.format,listing.count,listing.entries,JSON.stringify(listing.translations)]);
 return {format:listing.format,count:listing.count};
}
