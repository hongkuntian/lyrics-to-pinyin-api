import {spotifySample,bindSampleGrant,spotifyDocument} from './spotify.js';
import {POOL,hashID,licensedSongID,variantKey,fail,publicationGrant,descriptors,summary} from './core.js';
import {ARTIFACT_INDEX_FORMAT} from './artifact-index.js';
export const preparedActions={prepared_starters:['languages','variant','catalogStorefront'],prepared_lookup:['variant','use','spotify','artifactIndex'],prepared_reading:['songID','artifactIndex'],prepared_grant:['editionID','generation','use','variant','spotify','songID','reuseArtifacts','artifactIndex'],prepared_artifact:['editionID','generation','use','variant','spotify','songID','artifactID']};
// A first open that opts in gets the compact listing when one is stored for
// the edition, otherwise the full one. Every check before it is unchanged.
const listing=row=>row.artifactIndex?{artifactIndex:row.artifactIndex}:{artifacts:descriptors(row.bundle)};
export async function preparedRequest(input,{store,territory=null,now=Date.now()}={}){
 const action=input.action;
 if(!Object.hasOwn(preparedActions,action)||Object.keys(input).some(k=>k!=='action'&&!preparedActions[action].includes(k)))fail();
 if(input.variant!==undefined)variantKey(input.variant);
 if(Object.hasOwn(input,'artifactIndex')&&(input.artifactIndex!==ARTIFACT_INDEX_FORMAT||Object.hasOwn(input,'reuseArtifacts')))fail();
 const compact=input.artifactIndex===ARTIFACT_INDEX_FORMAT;
 if(action==='prepared_reading'){
  if(!licensedSongID(input.songID))fail();
  const row=await store.lookupReading(input.songID,{index:compact});
  if(!row?.bundle.recordingHash||row.bundle.songID!==input.songID)fail('prepared_unavailable',404);
  const grant=publicationGrant(row,'read',territory,now);
  return {state:'ready',edition:summary(row),grant,...listing(row)};
 }
 if(action==='prepared_starters'){
  if(!Array.isArray(input.languages)||!input.languages.length||input.languages.length>6||new Set(input.languages).size!==input.languages.length||input.languages.some(l=>!Object.hasOwn(POOL,l))||input.catalogStorefront!==undefined&&!/^[a-z]{2}$/.test(input.catalogStorefront))fail();
  const rows=await store.all();
  const latest=new Map();for(const row of rows)for(const v of row.bundle.variants){const k=variantKey(v);if(!latest.has(k))latest.set(k,row);}
  const ready=[];
  for(const row of rows){
   try{publicationGrant(row,'read',territory,now);}catch{continue;}
   const variants=row.bundle.variants.filter(v=>latest.get(variantKey(v))===row&&(!input.variant||variantKey(v)===variantKey(input.variant))&&(!input.catalogStorefront||v.storefront===input.catalogStorefront));
   if(!variants.length)continue;
   ready.push({...summary(row),variants});
  }
  return {preparedStarters:input.languages.map(language=>({language,songs:POOL[language].flatMap(song=>ready.filter(s=>s.songID===song.id))}))};
 }
 if(!['read','play'].includes(input.use))fail();
 const sample=spotifySample(input),variant=sample?.variant??input.variant;
 if(action==='prepared_lookup'){
  if(!variant)fail();
  const row=await store.lookup(variant,{index:compact});
  if(!row)return {state:'unprepared'};
  const grant=bindSampleGrant(publicationGrant(row,input.use,territory,now,variant),row,sample);
  return {state:'ready',edition:summary(row),grant,...listing(row)};
 }
 if(!hashID(input.editionID)||typeof input.generation!=='string'||!/^[1-9]\d{0,18}$/.test(input.generation)||input.use==='play'&&!variant)fail();
 if(action==='prepared_artifact'&&!hashID(input.artifactID))fail();
 // The pinned generation is immutable. Request this only when the client
 // already checked and still holds that generation's full artifact index.
 if(Object.hasOwn(input,'reuseArtifacts')&&input.reuseArtifacts!==true)fail();
 const reuseArtifacts=action==='prepared_grant'&&input.reuseArtifacts===true;
 if(input.songID!==undefined){
  if(!licensedSongID(input.songID))fail();
  if(input.use!=='read'||variant!==undefined)fail('variant_unavailable',403);
  const current=await store.lookupReading(input.songID,{descriptors:false});
  if(!current?.bundle.recordingHash||current.bundle.songID!==input.songID)fail('prepared_unavailable',404);
  publicationGrant(current,'read',territory,now);
  if(current.bundle.editionID!==input.editionID||String(current.generation)!==input.generation)fail('publication_changed',409);
 }
 const row=action==='prepared_grant'&&compact?await store.editionListing(input.editionID)
  :await store.edition(input.editionID,{artifactID:action==='prepared_artifact'?input.artifactID:null,descriptors:!reuseArtifacts});
 if(!row)fail('prepared_unavailable',404);
 if(row.bundle.recordingHash?input.songID!==row.bundle.songID:input.songID!==undefined)fail('variant_unavailable',403);
 // Withdrawal takes precedence over a stale generation: callers must close the page.
 const grant=bindSampleGrant(publicationGrant(row,input.use,territory,now,variant),row,sample);
 if(String(row.generation)!==input.generation)fail('publication_changed',409);
 if(variant){const latest=await store.lookup(variant,{descriptors:false});if(!latest||latest.bundle.editionID!==row.bundle.editionID)fail('publication_changed',409);}
 if(action==='prepared_grant')return reuseArtifacts?{state:'ready',grant,artifactsUnchanged:true}:{state:'ready',grant,...listing(row)};
 const value=row.bundle.artifacts.find(a=>a.id===input.artifactID);
 if(!value)fail('artifact_unavailable',404);
 const artifact=sample&&value.kind==='document'
  ?{...value,spotifyDocument:spotifyDocument(value,sample)}:value;
 return {state:'ready',grant,artifact};
}
