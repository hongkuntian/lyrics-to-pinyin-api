// Trusted offline publication and untrusted listener reads share identity rules.
import {reviewed} from './onboarding-pins.js';
import {validateReadingAids} from './reading-aids.js';
import {validatePreparedDocumentWire} from './document-wire.js';
import {vocalCoverage,validTimingProvenance} from '../vocal-timing.js';
import {validateInspectorManifest} from './compiler.js';
import {lineSelections} from '../song-library/study-line.js';
import {selectionV2,parseExplanation} from '../song-library/study-explanation.js';
import {translationRecipe} from '../song-library/translation.js';
import {createRequire} from 'node:module';
import {digest,LibraryError} from '../song-library/store.js';
import {independentProvider,canonicalJSON} from '../song-library/spotify-recording.js';
import {TARGETS} from '../song-library/languages.js';
const require=createRequire(import.meta.url),pool=require('../../data/starter-songs.json');
export const POOL=pool.languages;
export const hashID=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const fail=(code='invalid_request',status=400)=>{throw new LibraryError(code,status);};
export const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys.sort().join();
export function variantKey(v){
 if(!exact(v,['provider','catalogID','storefront'])||v.provider!=='apple'||!/^\d{1,30}$/.test(v.catalogID)||!/^[a-z]{2}$/.test(v.storefront))fail();
 return canonicalJSON(v);
}
export const artifact=(kind,content,selector={})=>({id:digest(canonicalJSON({kind,selector,content})),kind,selector,content});
export const editionIdentity=b=>digest(canonicalJSON({songID:b.songID,documentID:b.documentID,sourceHash:b.sourceHash,artifacts:b.artifacts.map(a=>a.id)}));
export const manifestFor=b=>b.artifacts.find(a=>a.kind==='manifest')?.content;
export const licensedSongID=id=>typeof id==='string'&&/^licensed-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)&&id.length<=64;
export const licensedRecordingKey=hash=>digest({independentRecording:hash});
export const licensedSourceHash=doc=>digest(canonicalJSON({language:doc.response.song.language,lines:doc.response.lines,structure:doc.structure}));
function validateLicensedDocument(b,d){
 const m=d.response.metadata,s=d.response.song;
 return d.recordingKey===licensedRecordingKey(b.recordingHash)&&d.sourceHash===licensedSourceHash(d)
  &&d.id===digest({recordingKey:d.recordingKey,sourceHash:d.sourceHash})
  &&s.id===b.songID&&s.title.original===b.display.title&&s.artist.original===b.display.artist&&s.duration===b.display.duration&&s.language===b.display.language
  &&!d.timingRevision&&!d.requestKey&&!d.canonicalRecordingID&&!d.recordingBinding&&!d.response.provider_translation
  &&!m.recording_match&&!m.catalog_resolution&&!m.lyric_timing&&!m.timing_quality&&!m.timing_correction
  &&m.word_timing_upgrade_supported!==true&&!d.response.song_details?.catalog_id
  &&d.response.lines.every(l=>l.timestamp==null&&l.vocalTiming==null&&l.wordTiming==null);
}
// ONB-D25 covers the approved recordings only. A future pool edit must not
// silently extend the owner's confirmation to another song or storefront.
const approvedPool=digest(canonicalJSON(POOL))==='61d2006f341b13c96be3e7da3b8ca6daeff6b2b6c46bc1a8050eb3987f68e8fd';
export function matchesOnboardingRelease(b,song,documentArtifactID){
 const pair=reviewed[b.songID],r=b.rights,e=b.recordingEvidence;
 // Core also checks uniqueness and membership of every variant and rehashes every artifact.
 return Object.hasOwn(reviewed,b.songID)&&pair[0]===documentArtifactID&&pair[1]===b.coverage?.nativeManifestHash
  &&b.variants.length===song.recordings.length&&r.reference==='ONB-D25'&&r.reviewer==='owner'&&r.sharingConfirmed===true
  &&r.worldwide&&r.territories.length===0&&r.expiresAt===null&&e.listeningVerified===false
  &&hashID(e.reference)&&hashID(b.coverage.parityReference)
  &&b.uses.length===2&&b.uses.includes('read')&&b.uses.includes('play');
}
export const publicationExpiry=r=>r.policy==='onboarding-46'&&r.expiresAt===null?Infinity:Date.parse(r.expiresAt);
export function validateBundle(b){
 const bad=()=>fail('invalid_publication',422);
 if(!b||!Array.isArray(b.artifacts)||b.version!==1||!hashID(b.documentID)||!hashID(b.sourceHash)||!hashID(b.editionID)||b.editionID!==editionIdentity(b))bad();
 const independent=Object.hasOwn(b,'recordingHash');
 if(!b.display||typeof b.display.title!=='string'||!b.display.title.trim()||typeof b.display.artist!=='string'||!b.display.artist.trim()||!Number.isFinite(b.display.duration)||b.display.duration<=0||!Array.isArray(b.variants)||!Array.isArray(b.uses))bad();
 const e=b.recordingEvidence,r=b.rights,c=b.coverage;
 const onboarding=r?.policy==='onboarding-46';
 const song=independent?null:Object.values(POOL).flat().find(s=>s.id===b.songID);
 if(e?.documentID!==b.documentID||e?.sourceHash!==b.sourceHash||!e?.reference||!e.reviewer||!r?.reference||!r.reviewer||
  typeof r.worldwide!=='boolean'||!Array.isArray(r.territories)||r.territories.some(t=>!/^[A-Z]{2}$/.test(t)))bad();
 if(onboarding){
  if(independent||!approvedPool)bad();
 }else if(r.acquisition!==true||r.derivatives!==true||r.persistentServing!==true||!Number.isFinite(Date.parse(r.expiresAt)))bad();
 if(independent){
  if(!licensedSongID(b.songID)||!hashID(b.recordingHash)||b.variants.length||b.documentVariant!=null||b.uses.length!==1||b.uses[0]!=='read'
   ||e.recordingHash!==b.recordingHash||r.source?.provider!=='independent'||r.source.itemID!==b.songID)bad();
 }else{
  if(!song||!b.variants.length||new Set(b.variants.map(variantKey)).size!==b.variants.length||b.variants.some(v=>!song.recordings.some(r=>r.catalog_id===v.catalogID&&r.storefront===v.storefront&&(!onboarding||Math.abs(b.display.duration-r.duration)<=3)))
   ||!b.variants.some(v=>variantKey(v)===variantKey(b.documentVariant))||!b.uses.includes('read')||b.uses.some(u=>!['read','play'].includes(u))
   ||!Array.isArray(e.variants)||canonicalJSON(e.variants.map(variantKey).sort())!==canonicalJSON(b.variants.map(variantKey).sort())||e.timingVerified!==true||(!onboarding&&e.listeningVerified!==true))bad();
 }
 if(c?.complete!==true||!c.parityReference||canonicalJSON([...c.targets].sort())!==canonicalJSON(Object.keys(TARGETS).sort())||!Array.isArray(b.artifacts)||!b.artifacts.length||b.artifacts.length>20000)bad();
 if(Buffer.byteLength(JSON.stringify(b))>20_000_000)bad();
 const ids=new Set();for(const a of b.artifacts){if(!['document','translation','batch','explanation','manifest'].includes(a.kind)||!a.selector||a.id!==artifact(a.kind,a.content,a.selector).id||ids.has(a.id))bad();ids.add(a.id);}
 const docs=b.artifacts.filter(a=>a.kind==='document'),manifests=b.artifacts.filter(a=>a.kind==='manifest');
 if(docs.length!==1||manifests.length!==1||docs[0].content.id!==b.documentID||docs[0].content.sourceHash!==b.sourceHash||c.nativeManifestHash!==manifests[0].id)bad();
 if(onboarding&&!matchesOnboardingRelease(b,song,docs[0].id))bad();
 const d=docs[0].content,p=d.response?.metadata?.lyric_timing;
 try{validatePreparedDocumentWire(d,{independent});validateReadingAids(d);}catch{bad();}
 if(independent){
  if(!validateLicensedDocument(b,d))bad();
 }else{
 if(d.response.song.duration!=null&&Math.abs(b.display.duration-d.response.song.duration)>3)bad();
 const match=d.response.metadata.recording_match,resolution=d.response.metadata.catalog_resolution;
 if(match&&(match.catalog_id!==b.documentVariant.catalogID||Math.abs(b.display.duration-match.duration)>3))bad();
 if(resolution&&(resolution.version!=='catalog-recording-1'||!['same_catalog_id','catalog_equivalent','reviewed_alias'].includes(resolution.method)||resolution.requested.catalog_id!==b.documentVariant.catalogID||resolution.requested.storefront!==b.documentVariant.storefront||!/^apple:\d{1,20}$/.test(resolution.canonical_recording_id)||!resolution.catalog_items.length||resolution.catalog_items.length>24||!resolution.catalog_items.some(i=>i.catalog_id===b.documentVariant.catalogID)||resolution.catalog_items.some(i=>!/^\d{1,20}$/.test(i.catalog_id)||!/^[a-z]{2}$/.test(i.storefront))))bad();
 if(d.recordingKey!==digest({catalogID:b.documentVariant.catalogID,storefront:b.documentVariant.storefront})||p?.recordingID!==b.documentVariant.catalogID)bad();
 if(r.source?.provider!==independentProvider(d.response?.metadata?.source)||r.source?.itemID!==String(d.response?.song?.id)||!validTimingProvenance(p)||!vocalCoverage(d.response?.lines,{duration:d.response?.song?.duration,durationResolution:p.durationResolution??0,provenance:true}).complete)bad();
 }
 const m=manifests[0].content;
 if(!exact(m,['version','documentID','sourceHash','requests'])||m.version!==1||m.documentID!==b.documentID||m.sourceHash!==b.sourceHash||!Array.isArray(m.requests)||!m.requests.length||m.requests.length>20000)bad();
 // Required coverage is derived from the exact manifest, not a boolean supplied by a publisher.
 const requests=m.requests.map(q=>canonicalJSON({kind:q.kind,selector:q.selector}));
 if(new Set(requests).size!==requests.length)bad();
 if(b.artifacts.length!==m.requests.length+2)bad();
 const supplied=new Set(b.artifacts.map(({kind,selector})=>canonicalJSON({kind,selector})));
 if(requests.some(key=>!supplied.has(key)))bad();
 const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
 const translations=Object.fromEntries(b.artifacts.filter(a=>a.kind==='translation').map(a=>[a.selector.target,a.content]));
 try{validateInspectorManifest(docs[0].content,translations,m);}catch{bad();}
 for(const a of b.artifacts.filter(a=>['translation','batch','explanation'].includes(a.kind))){
  if(!uuid(a.content.id)||a.content.documentID!==b.documentID||a.content.sourceHash&&a.content.sourceHash!==b.sourceHash)bad();
  const v=a.content;
  if(a.kind==='translation'){
   if(v.recipe!==translationRecipe(v.target)||v.sourceHash!==b.sourceHash||v.notesLanguage!==v.target||!Array.isArray(v.sourceNotes)||!Array.isArray(v.lines)||v.lines.length!==d.structure.occurrences.length)bad();
   for(const [i,line] of v.lines.entries()){const o=d.structure.occurrences[i];if(line.sourceID!==o.sourceID||typeof line.lyricText!=='string'||!line.lyricText.trim()||line.lyricText.length>4000||/[\r\n\v\f\u0085\u2028\u2029]/.test(line.lyricText)||typeof line.text!=='string'||line.speakerID!==o.speakerID||line.startsTurn!==o.startsTurn)bad();
    const speaker=d.structure.speakers.find(s=>s.id===o.speakerID),expectedText=o.startsTurn?`${speaker?.displayName??''}: ${line.lyricText}`:line.lyricText;
    if(line.text!==expectedText||line.text.length>12000)bad();
    if((v.identity||v.target===d.response.song.language)&&(v.target!==d.response.song.language||v.identity!==true||line.lyricText!==o.lyricText))bad();
   }
   for(const note of v.sourceNotes){const o=d.structure.occurrences.find(o=>o.sourceID===note?.sourceID);if(!exact(note,['sourceID','sourceQuote','kind','explanation'])||!o||typeof note.sourceQuote!=='string'||!note.sourceQuote||!o.sourceText.includes(note.sourceQuote)||!['uncertain_source','ambiguous_reading'].includes(note.kind)||typeof note.explanation!=='string'||!note.explanation||note.explanation.length>4000)bad();}
  }
  if(a.kind==='batch'&&(a.content.recipe!==a.selector.recipe||canonicalJSON(a.content.studyText)!==canonicalJSON(a.selector.studyText)||canonicalJSON(a.content.manifest)!==canonicalJSON(a.selector.manifest)||a.content.explanationLanguage!==a.selector.explanationLanguage))bad();
  if(['batch','explanation'].includes(a.kind)){
   const t=a.selector.studyText.layer==='translation'?translations[a.selector.studyText.target]:null;
   if(v.translationID!==(t?.id??null))bad();
   try{
    if(a.kind==='batch'){
     const selections=lineSelections(d,a.selector,t);
     if(!Array.isArray(v.items)||v.items.length!==selections.length)bad();
     for(const [i,item] of v.items.entries()){const selected=selections[i];
      if(!exact(item,['id','meaning','context','uncertainty','sourceQuote','grammar'])||item.id!==selected.id||item.sourceQuote!==selected.text||item.grammar!=='')bad();
      for(const [field,max] of [['meaning',400],['context',800],['uncertainty',400]])if(typeof item[field]!=='string'||item[field].length>max||field!=='uncertainty'&&!item[field].trim())bad();
     }
    }else{
     const selected=selectionV2(d,a.selector,t);if(v.contractVersion!==2||v.sourceID!==selected.sourceID||v.lower!==selected.lower||v.upper!==selected.upper)bad();
     parseExplanation(JSON.stringify(Object.fromEntries(['meaning','context','grammar','uncertainty','sourceQuote'].map(k=>[k,v[k]]))),selected);
    }
   }catch{bad();}
  }
  if(a.kind==='explanation'&&(a.content.recipe!==a.selector.recipe||canonicalJSON(a.content.studyText)!==canonicalJSON(a.selector.studyText)||canonicalJSON(a.content.selection)!==canonicalJSON(a.selector.selection)||a.content.explanationLanguage!==a.selector.explanationLanguage))bad();
 }
 for(const target of Object.keys(TARGETS))if(!b.artifacts.some(a=>a.kind==='translation'&&a.selector.target===target&&a.content.target===target&&a.content.id===a.selector.revisionID))bad();
 if(!Array.isArray(c.requiredArtifactIDs)||canonicalJSON([...c.requiredArtifactIDs].sort())!==canonicalJSON([...ids].sort()))bad();
 return b;
}
export function publicationGrant(row,use,territory=null,now=Date.now(),variant=null){
 const b=row.bundle,r=b.rights,expiry=publicationExpiry(r);
 if(row.state!=='published'||!(expiry>now)||!r.worldwide&&(!territory||!r.territories.includes(territory)))fail('prepared_unavailable',404);
 if(!b.uses.includes(use))fail('variant_unavailable',403);
 if(variant&&!b.variants.some(v=>variantKey(v)===variantKey(variant))||use==='play'&&!variant)fail('variant_unavailable',403);
 return {editionID:b.editionID,generation:String(row.generation),documentID:b.documentID,sourceHash:b.sourceHash,use,onlineRequired:true,expiresAt:new Date(Math.min(now+300_000,expiry)).toISOString()};
}
export const descriptors=b=>b.artifacts.map(({id,kind,selector})=>({id,kind,selector}));
export const summary=row=>({language:row.bundle.recordingHash?row.bundle.display.language:Object.keys(POOL).find(l=>POOL[l].some(s=>s.id===row.bundle.songID)),songID:row.bundle.songID,editionID:row.bundle.editionID,generation:String(row.generation),...row.bundle.display,
 ...(row.bundle.recordingHash?{recordingHash:row.bundle.recordingHash}:{documentVariant:row.bundle.documentVariant}),
 variants:row.bundle.variants,uses:row.bundle.uses,documentID:row.bundle.documentID,sourceHash:row.bundle.sourceHash});
