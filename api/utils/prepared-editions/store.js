import {verifyReadingAids} from './reading-aids.js';
import {validateBundle,variantKey,publicationExpiry,fail} from './core.js';
const readingKey=songID=>'reading:'+songID;
export class PreparedEditionStore{
 constructor(db){this.db=db;}
 // Summary lists never load protected corpus bodies or historical withdrawn bundles.
 async edition(id,{artifactID=null,descriptors=true}={}){
  const projection=artifactID?`jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a) FROM jsonb_array_elements(e.bundle->'artifacts') a WHERE a->>'id'=$2),'[]'::jsonb))`:
   descriptors?`jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a - 'content') FROM jsonb_array_elements(e.bundle->'artifacts') a),'[]'::jsonb))`:null;
  const artifacts=projection?` || ${projection}`:'';
  return (await this.db.query(`SELECT (e.bundle - 'artifacts' - 'coverage')${artifacts} AS bundle,e.generation::text,e.state FROM prepared_editions e WHERE edition_id=$1`,artifactID?[id,artifactID]:[id])).rows[0]??null;
 }
 async lookup(variant,{descriptors=true}={}){return this.lookupKey(variantKey(variant),descriptors);}
 async lookupReading(songID,{descriptors=true}={}){return this.lookupKey(readingKey(songID),descriptors);}
 async lookupKey(key,descriptors=true){
  const artifactProjection=descriptors?" || jsonb_build_object('artifacts',coalesce((SELECT jsonb_agg(a - 'content') FROM jsonb_array_elements(e.bundle->'artifacts') a),'[]'::jsonb))":"";
  return (await this.db.query(`SELECT (e.bundle - 'artifacts' - 'coverage')${artifactProjection} AS bundle,e.generation::text,e.state FROM prepared_edition_variants v JOIN prepared_editions e ON e.edition_id=v.edition_id WHERE v.variant_key=$1 ORDER BY e.generation DESC LIMIT 1`,[key])).rows[0]??null;}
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
   return {editionID:bundle.editionID,generation:row.generation,state:'published'};
  });
 }
 async withdraw(id,expectedGeneration){
  return this.db.transaction(async db=>{
   await db.query('SELECT pg_advisory_xact_lock(71309,41)');
   const row=(await db.query(`UPDATE prepared_editions SET state='withdrawn',generation=nextval('prepared_publication_generation'),updated_at=now() WHERE edition_id=$1 AND generation=$2::bigint AND state='published' RETURNING generation::text`,[id,expectedGeneration])).rows[0];
   if(!row)fail('publication_changed',409);return {editionID:id,generation:row.generation,state:'withdrawn'};
  });
 }
}
