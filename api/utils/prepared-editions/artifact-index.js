// Compact first-open listing of one immutable publication's artifacts.
//
// A full listing sends every descriptor ({id, kind, selector}); word batch
// selectors make that about 1.6 MB per edition. The compact listing pairs the
// SHA-256 of each action, canonicalJSON({kind, selector}) (the publication's
// own request identity in validateBundle), with its artifact ID. A client
// recomputes the action key from the selector it builds and reads the same
// artifact ID it would have found in the full listing. Translation
// descriptors stay whole because a client enumerates them by target.
import {createHash} from 'node:crypto';
import {canonicalJSON} from '../song-library/spotify-recording.js';
import {TARGETS} from '../song-library/languages.js';
import {hashID,editionIdentity} from './core.js';

export const ARTIFACT_INDEX_FORMAT='action-sha256-1';
const RECORD=64,MAX_ARTIFACTS=20000;
const KINDS=['document','manifest','translation','batch','explanation'];
// The native client's selector decoder refuses any other key.
const SELECTOR_KEYS=new Set(['target','revisionID','contractVersion','recipe','studyText','explanationLanguage','manifest','selection']);
// The native decoders drop unknown nested fields and read null as absent, so
// they would compute a different key for such a selector. Keep its edition's
// full listing, which the client resolves by decoded value instead.
const only=(v,keys)=>object(v)&&Object.keys(v).every(k=>keys.includes(k));
const noNull=v=>v!==null&&(typeof v!=='object'||Object.values(v).every(noNull));
const selection=v=>only(v,['offsetUnit','ranges','textHash'])&&(v.ranges===undefined||Array.isArray(v.ranges)&&v.ranges.every(r=>only(r,['lower','upper'])));
const nativeSelector=s=>noNull(s)&&(s.studyText===undefined||only(s.studyText,['layer','revisionID','occurrenceID','target']))
 &&(s.selection===undefined||selection(s.selection))
 &&(s.manifest===undefined||Array.isArray(s.manifest)&&s.manifest.every(e=>only(e,['id','selection'])&&(e.selection===undefined||selection(e.selection))));
const uuid=v=>typeof v==='string'&&/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

export const actionKey=({kind,selector})=>createHash('sha256').update(canonicalJSON({kind,selector}),'utf8').digest('hex');
export const entriesLength=count=>4*Math.ceil(count*RECORD/3);

function translationDescriptor(item){
 return item.kind==='translation'&&object(item.selector)&&Object.keys(item.selector).sort().join()==='revisionID,target'
  &&Object.hasOwn(TARGETS,item.selector.target)&&uuid(item.selector.revisionID);
}

// Mirrors what the native client checks in a full listing, so an edition it
// would refuse keeps its full listing (and the same refusal).
function listingProblem(items){
 if(!Array.isArray(items)||!items.length||items.length>MAX_ARTIFACTS)return 'count';
 const targets=new Set(),wordLanguages=new Set();let documents=0,manifests=0;
 for(const item of items){
  if(!object(item)||!hashID(item.id)||!KINDS.includes(item.kind)||!object(item.selector)||Object.keys(item.selector).some(k=>!SELECTOR_KEYS.has(k)))return 'descriptor';
  if(!nativeSelector(item.selector))return 'selector';
  const empty=!Object.keys(item.selector).length;
  if(item.kind==='document'){if(!empty)return 'document';documents++;}
  if(item.kind==='manifest'){if(!empty)return 'manifest';manifests++;}
  if(item.kind==='translation'){if(!translationDescriptor(item)||targets.has(item.selector.target))return 'translation';targets.add(item.selector.target);}
  if(item.kind==='batch'&&item.selector.studyText?.layer==='original'&&typeof item.selector.explanationLanguage==='string')wordLanguages.add(item.selector.explanationLanguage);
 }
 const all=Object.keys(TARGETS).sort().join();
 if(documents!==1||manifests!==1)return 'document';
 if([...targets].sort().join()!==all)return 'translation';
 if([...wordLanguages].sort().join()!==all)return 'words';
 return null;
}

// edition: {editionID,songID,documentID,sourceHash}; items: descriptors in bundle order.
// Returns null when the edition must keep its full listing.
export function buildArtifactIndex(edition,items){
 if(listingProblem(items))return null;
 if(editionIdentity({songID:edition.songID,documentID:edition.documentID,sourceHash:edition.sourceHash,artifacts:items})!==edition.editionID)return null;
 const entries=Buffer.alloc(items.length*RECORD),keys=new Set(),ids=new Set();
 for(const [i,item] of items.entries()){
  const key=actionKey(item);
  if(keys.has(key)||ids.has(item.id))return null;
  keys.add(key);ids.add(item.id);
  entries.write(key,i*RECORD,'hex');entries.write(item.id,i*RECORD+32,'hex');
 }
 return {format:ARTIFACT_INDEX_FORMAT,count:items.length,entries:entries.toString('base64'),
  translations:items.filter(a=>a.kind==='translation').map(({id,kind,selector})=>({id,kind,selector:{target:selector.target,revisionID:selector.revisionID}}))};
}

// Re-check a stored listing before serving it: the IDs must be exactly this
// edition's (its ID is a digest over them), and every translation must sit
// under its own action key. Returns the wire value, or null to serve in full.
export function verifiedArtifactIndex(edition,stored){
 if(!object(stored)||stored.format!==ARTIFACT_INDEX_FORMAT||!Number.isInteger(stored.count)||stored.count<1||stored.count>MAX_ARTIFACTS
  ||typeof stored.entries!=='string'||stored.entries.length!==entriesLength(stored.count)||!/^[A-Za-z0-9+/]+={0,2}$/.test(stored.entries)
  ||!Array.isArray(stored.translations)||stored.translations.length!==Object.keys(TARGETS).length)return null;
 const raw=Buffer.from(stored.entries,'base64');
 if(raw.length!==stored.count*RECORD)return null;
 const ids=[],byKey=new Map();
 for(let i=0;i<stored.count;i++){
  const key=raw.toString('hex',i*RECORD,i*RECORD+32),id=raw.toString('hex',i*RECORD+32,(i+1)*RECORD);
  if(byKey.has(key))return null;
  byKey.set(key,id);ids.push(id);
 }
 if(new Set(ids).size!==ids.length)return null;
 if(editionIdentity({songID:edition.songID,documentID:edition.documentID,sourceHash:edition.sourceHash,artifacts:ids.map(id=>({id}))})!==edition.editionID)return null;
 const targets=new Set();
 for(const item of stored.translations){
  if(!object(item)||Object.keys(item).sort().join()!=='id,kind,selector'||!translationDescriptor(item)||targets.has(item.selector.target)||byKey.get(actionKey(item))!==item.id)return null;
  targets.add(item.selector.target);
 }
 for(const kind of ['document','manifest'])if(!byKey.has(actionKey({kind,selector:{}})))return null;
 return {format:stored.format,count:stored.count,entries:stored.entries,translations:stored.translations};
}
