import {acceptedTranslations,assembleBundle,studyArtifact,validateInspectorManifest} from './compiler.js';
import {artifact,exact,fail,hashID,licensedRecordingKey,licensedSongID,licensedSourceHash,validateBundle} from './core.js';
import {validatePreparedDocumentWire} from './document-wire.js';
import {prepareReadingAids} from './reading-aids.js';
import {canonicalJSON} from '../song-library/spotify-recording.js';
import {digest} from '../song-library/store.js';

const key=entry=>canonicalJSON({kind:entry.kind,selector:entry.selector});

// Rebind reviewed, untimed artifacts to a publisher-owned recording. The
// approved prior document and exact native manifest establish selection parity.
export async function prepareLicensedReading({document,ready,recordingHash,spec}){
 if(!licensedSongID(spec?.songID)||!hashID(recordingHash)||recordingHash!==spec.recordingHash||
  !ready?.complete||ready.sourceHash!==document?.sourceHash||
  !exact(ready.manifest,['version','documentID','sourceHash','requests'])||
  artifact('document',document).id!==spec.sourceArtifactID||
  artifact('manifest',ready.manifest).id!==spec.studyManifestID||
  digest(canonicalJSON(ready))!==spec.reviewedReadingHash)fail('licensed_reading_source_changed',422);
 validatePreparedDocumentWire(document,{independent:true});
 validateInspectorManifest(document,ready.translations,ready.manifest);
 if(!Array.isArray(ready.artifacts))fail('preparation_incomplete',422);
 const previous=new Map(ready.artifacts.map(a=>[key(a),a]));
 const oldStudy=ready.manifest.requests.filter(q=>q.kind!=='translation');
 if(previous.size!==oldStudy.length||ready.artifacts.length!==oldStudy.length||
    oldStudy.some(q=>!previous.has(key(q)))||ready.artifacts.some(a=>artifact(a.kind,a.content,a.selector).id!==a.id))fail('preparation_incomplete',422);

 const {song,lines,quality,metadata,song_details}=document.response;
 const recordingKey=licensedRecordingKey(recordingHash);
 const sourceHash=licensedSourceHash(document);
 const doc=await prepareReadingAids({
  recordingKey,sourceHash,id:digest({recordingKey,sourceHash}),
  selectionRevision:'licensed-reading-1',structure:document.structure,
  response:{song:{...song,id:spec.songID},lines,quality,metadata,...(song_details?{song_details}:{})}
 });
 for(const [profile,aid] of Object.entries(doc.preparedReadingAids??{})){
  const reviewed=document.preparedReadingAids?.[profile];
  if(aid.readingRevision!==reviewed?.readingRevision||canonicalJSON(aid.lines)!==canonicalJSON(reviewed.lines))fail('licensed_reading_source_changed',422);
 }
 const translations=acceptedTranslations(doc,Object.values(ready.translations).map(t=>({target:t.target,content:{lines:t.lines,sourceNotes:t.sourceNotes}})));
 const studyArtifacts=[],requests=[];
 for(const q of ready.manifest.requests){
  if(q.kind==='translation'){
   const {target}=q.selector;
   requests.push({kind:q.kind,selector:{target,revisionID:translations[target].id}});
   continue;
  }
  const s=q.selector,ref=s.studyText;
  const next={kind:q.kind,selector:{...s,studyText:{...ref,revisionID:ref.layer==='original'?doc.id:translations[ref.target].id}}};
  const v=previous.get(key(q)).content;
  const content=q.kind==='batch'?{items:v.items}:
   Object.fromEntries(['meaning','context','grammar','uncertainty','sourceQuote'].map(k=>[k,v[k]]));
  studyArtifacts.push(studyArtifact(doc,translations,{...next,id:digest(canonicalJSON(next))},{content}));
  requests.push(next);
 }
 const manifest={version:1,documentID:doc.id,sourceHash:doc.sourceHash,requests};
 const bundle=assembleBundle({doc,translations,manifest,studyArtifacts,spec:{
  songID:spec.songID,display:{title:song.title.original,artist:song.artist.original,duration:song.duration,language:song.language},
  variants:[],uses:['read'],rights:spec.rights,recordingHash,
  recordingEvidence:{reference:spec.recordingEvidence?.reference,reviewer:spec.recordingEvidence?.reviewer,recordingHash,documentID:doc.id,sourceHash:doc.sourceHash},
  parityReference:spec.parityReference
 }});
 return validateBundle(bundle);
}
