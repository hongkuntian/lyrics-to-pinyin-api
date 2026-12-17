import test from 'node:test';
import assert from 'node:assert/strict';
import {bundle} from '../helpers/prepared-edition.js';
import {descriptors,editionIdentity} from '../../api/utils/prepared-editions/core.js';
import {ARTIFACT_INDEX_FORMAT,actionKey,buildArtifactIndex,verifiedArtifactIndex,entriesLength} from '../../api/utils/prepared-editions/artifact-index.js';

const listingOf=b=>[{editionID:b.editionID,songID:b.songID,documentID:b.documentID,sourceHash:b.sourceHash},descriptors(b)];
const records=index=>{
 const raw=Buffer.from(index.entries,'base64');
 return Array.from({length:index.count},(_,i)=>[raw.toString('hex',i*64,i*64+32),raw.toString('hex',i*64+32,i*64+64)]);
};
// Re-derive an edition ID after a deliberate listing change, so a refusal is
// attributable to the change itself rather than to a stale identity.
const rebound=(b,items)=>{const e={...b,artifacts:items};return [{editionID:editionIdentity(e),songID:b.songID,documentID:b.documentID,sourceHash:b.sourceHash},items];};

// The native client's Swift tests pin the same five keys.
test('action keys are SHA-256 of canonicalJSON({kind, selector}) and match the native golden vectors',()=>{
 const id='24e50f9d-6b3d-52d5-a8fb-c1d2c82d864e';
 assert.equal(actionKey({kind:'document',selector:{}}),'fa6bd32b40b10d1ec1561cc3dedd3e48d8af8551fceb86bc34e142ac04410656');
 assert.equal(actionKey({kind:'translation',selector:{target:'zh-Hant',revisionID:id}}),'61656f568c60c7652d7193a5ca17f3b2828426c5f3ba96d6c688c9d56f3e4c86');
 assert.equal(actionKey({kind:'batch',selector:{contractVersion:1,recipe:'study-line-1',explanationLanguage:'fr',
  studyText:{layer:'translation',revisionID:id,occurrenceID:'L0012',target:'en'},
  manifest:[{id:'w0-2',selection:{offsetUnit:'grapheme',ranges:[{lower:0,upper:2}],textHash:'a'.repeat(64)}},
   {id:'w3-10',selection:{offsetUnit:'grapheme',ranges:[{lower:3,upper:10}],textHash:'b'.repeat(64)}}]}}),
  'c372e0d48fc2ec1057129fb87bb15b9f522476af0a560f013d70a99b143be234');
 assert.equal(actionKey({kind:'explanation',selector:{contractVersion:2,recipe:'study-explanation-2',explanationLanguage:'zh-Hans',
  studyText:{layer:'original',revisionID:'c'.repeat(64),occurrenceID:'L0001'},selection:{offsetUnit:'grapheme',ranges:[{lower:4,upper:5}],textHash:'d'.repeat(64)}}}),
  'e407b4ef74566bf737471770e6548ada59a7d2b4ae0100a9635a07a7218efd6c');
 // Non-ASCII, a quote, a backslash, a slash and a newline: the app's general canonical route.
 assert.equal(actionKey({kind:'explanation',selector:{contractVersion:2,recipe:'study-explanation-2',explanationLanguage:'ja',
  studyText:{layer:'original',revisionID:'c'.repeat(64),occurrenceID:'L/0001 "星"\\\n'},selection:{offsetUnit:'grapheme',ranges:[{lower:0,upper:1}],textHash:'d'.repeat(64)}}}),
  '5c3f7eeba79657ce60d2c5df4ef3d3bb3edea3864ae5ca772f5f17340b469da4');
 // Key order in the stored selector does not change the key.
 assert.equal(actionKey({selector:{revisionID:id,target:'zh-Hant'},kind:'translation'}),'61656f568c60c7652d7193a5ca17f3b2828426c5f3ba96d6c688c9d56f3e4c86');
});

test('a compact listing keeps every artifact ID in order under its action key, and translations whole',()=>{
 const b=bundle(),[edition,items]=listingOf(b),index=buildArtifactIndex(edition,items);
 assert.equal(index.format,ARTIFACT_INDEX_FORMAT);
 assert.equal(index.count,b.artifacts.length);
 assert.equal(index.entries.length,entriesLength(index.count));
 assert.deepEqual(records(index),items.map(item=>[actionKey(item),item.id]));
 assert.deepEqual(index.translations,items.filter(a=>a.kind==='translation'));
 assert.deepEqual(verifiedArtifactIndex(edition,index),index);
 assert.ok(JSON.stringify(index).length<JSON.stringify(items).length);
});

test('an edition with a selector the app would re-encode differently keeps its full listing',()=>{
 const b=bundle(),[,items]=listingOf(b);
 const batch=items.findIndex(a=>a.kind==='batch'&&a.selector.studyText.layer==='original');
 const at=(change)=>items.map((a,i)=>i===batch?{...a,selector:change(structuredClone(a.selector))}:a);
 const variants={
  nestedNull:at(s=>({...s,studyText:{...s.studyText,target:null}})),
  topNull:at(s=>({...s,recipe:null})),
  studyTextExtra:at(s=>({...s,studyText:{...s.studyText,translation:'context'}})),
  entryExtra:at(s=>({...s,manifest:s.manifest.map((e,i)=>i?e:{...e,note:'x'})})),
  selectionExtra:at(s=>({...s,manifest:s.manifest.map((e,i)=>i?e:{...e,selection:{...e.selection,script:'x'}})})),
  rangeExtra:at(s=>({...s,manifest:s.manifest.map((e,i)=>i?e:{...e,selection:{...e.selection,ranges:[{...e.selection.ranges[0],step:1}]}})}))
 };
 for(const [name,changed] of Object.entries(variants))assert.equal(buildArtifactIndex(...rebound(b,changed)),null,name);
 assert.notEqual(buildArtifactIndex(...rebound(b,items)),null);
});

test('an edition the native client would refuse in full keeps its full listing',()=>{
 const b=bundle(),[edition,items]=listingOf(b);
 const translation=items.findIndex(a=>a.kind==='translation'),batch=items.findIndex(a=>a.kind==='batch'&&a.selector.studyText.layer==='original');
 const variants={
  // Two artifacts behind one action could not be told apart by key.
  duplicate:items.map((a,i)=>i===batch+1?{...a,kind:items[batch].kind,selector:items[batch].selector}:a),
  extraKey:items.map((a,i)=>i===batch?{...a,selector:{...a.selector,translation:'context'}}:a),
  translationShape:items.map((a,i)=>i===translation?{...a,selector:{...a.selector,note:'x'}}:a),
  missingTarget:items.filter((_,i)=>i!==translation),
  missingWords:items.filter(a=>!(a.kind==='batch'&&a.selector.studyText.layer==='original'&&a.selector.explanationLanguage==='fr')),
  twoDocuments:items.map((a,i)=>i===batch?{...a,kind:'document',selector:{}}:a),
  badID:items.map((a,i)=>i===0?{...a,id:'X'.repeat(64)}:a),
  unknownKind:items.map((a,i)=>i===batch?{...a,kind:'grammar'}:a)
 };
 for(const [name,changed] of Object.entries(variants))assert.equal(buildArtifactIndex(...rebound(b,changed)),null,name);
 // IDs that are not exactly this edition's never become its listing.
 assert.equal(buildArtifactIndex({...edition,editionID:'f'.repeat(64)},items),null);
 assert.equal(buildArtifactIndex(edition,[...items].reverse()),null);
 assert.equal(buildArtifactIndex(edition,[]),null);
});

test('a stored listing is served only if it still matches its edition exactly',()=>{
 const b=bundle(),[edition,items]=listingOf(b),index=buildArtifactIndex(edition,items);
 const raw=Buffer.from(index.entries,'base64');
 const swapped=Buffer.from(raw);raw.copy(swapped,32,64+32,128);raw.copy(swapped,64+32,32,64);
 const otherTarget=index.translations.map((t,i)=>i===0?{...t,id:index.translations[1].id}:t);
 const cases={
  swappedIDs:{...index,entries:swapped.toString('base64')},
  translationUnderAnotherKey:{...index,translations:otherTarget},
  missingTranslation:{...index,translations:index.translations.slice(1)},
  extraTranslationField:{...index,translations:index.translations.map((t,i)=>i?t:{...t,selector:{...t.selector,note:'x'}})},
  truncated:{...index,count:index.count-1},
  wrongFormat:{...index,format:'action-sha256-2'},
  notBase64:{...index,entries:'*'.repeat(index.entries.length)}
 };
 for(const [name,stored] of Object.entries(cases))assert.equal(verifiedArtifactIndex(edition,stored),null,name);
 assert.equal(verifiedArtifactIndex({...edition,songID:'cmn-other'},index),null);
});
