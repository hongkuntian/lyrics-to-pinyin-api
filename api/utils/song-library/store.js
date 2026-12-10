import {permitsSpotifyTiming} from '../spotify-corroboration-cache.js';
import {isSpotifyRecording,spotifyLyricPointer,spotifyHashes,spotifyBinding,canonicalJSON,modelContextFromSource,sourceCapsule,validSpotifyCandidate} from './spotify-recording.js';
import {canonicalTarget} from './languages.js';
import {createHash,randomUUID} from 'node:crypto';
import {currentTranslationSQL,publishRevision,revisions} from './revisions.js';
import {budget,checkBudget,checkEmergencyBudget,configureReviews,reserveReview,claimReviewOperation,finishReviewOperation,releaseReviewOperation} from './spending.js';
import {hasHanLyricText} from '../lyric-language.js';
import {translationIdentity} from './translation-identity.js';
import {reusableTranslation,jobForDocument} from './translation-reuse.js';
import {hasActivePro,reserveMemberUsage,settleMemberUsage} from '../membership/store.js';
import {reservationMicros,MODEL} from './translation.js';
import {hasVocalTiming,bindAppleTimingRequest} from './apple-vocal-timing.js';
import {selectedDocumentFromRow,validateSelectedDocument,SELECTED_SOURCE_REVISION} from './selected-source.js';
import {validProviderDialectPair,servedProviderDialect,withoutProviderDialect} from '../provider-dialect.js';

export class LibraryError extends Error {
  constructor(code,status=409) { super(code);this.code=code;this.status=status; }
}
export const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const first=async(db,sql,args=[])=> (await db.query(sql,args)).rows[0] ?? null;
const lockLookup=(db,key,revision,owner)=>first(db,`SELECT owner FROM lyric_lookups WHERE request_key=$1 AND selection_revision=$2
  AND owner=$3 AND expires_at>now() FOR UPDATE`,[key,revision,owner]);
function canonicalRequestKey(row) {
  const hash=row.request_evidence?.requestHash;
  if(hash && (row.request_key===hash || row.request_key===spotifyLyricPointer(hash,3)))return hash;
  return null; // Preserve the row ID for a lease-owned repair.
}
function storedResponse(row) {
  const response={...row.response};
  if(row.source_capsule&&row.request_recording) {
    const metadata={...response.metadata};
    if(metadata.lyric_timing?.corroboration)metadata.corroboration_verified_at_ms=row.request_evidence?.corroborationVerifiedAtMS;
    if(row.request_evidence?.bilingualArtistBinding!==undefined)
      metadata.bilingual_artist_binding=row.request_evidence.bilingualArtistBinding;
    response.metadata=metadata;
  }
  if(row.song_details)response.song_details=row.song_details;
  if(row.provider_translation)response.provider_translation=row.provider_translation;
  // A request pointer serves its own dialect estimate with the provider
  // evidence it was derived from (request_evidence.providerDialect and
  // .providerEvidence), only while that pair names this document's source,
  // its analysed text and its full lines (provider-dialect.js).
  if(!row.source_capsule||!row.request_recording)return response;
  return servedProviderDialect(response,row.request_evidence);
}
const document=row=>row && (selectedDocumentFromRow(row)??bindAppleTimingRequest({id:row.id,recordingKey:row.recording_key,sourceHash:row.source_hash,
  canonicalRecordingID:row.canonical_recording_id??null,textRevision:row.text_revision??null,timingRevision:row.timing_revision??null,readingRevision:row.reading_revision??null,
  ...(row.source_capsule?{sourceCapsule:row.source_capsule,modelContext:row.model_context,
    ...(row.request_recording?{requestRecording:row.request_recording,requestEvidence:row.request_evidence,requestKey:canonicalRequestKey(row)}:{})}:{}),
  selectionRevision:row.selection_revision,checkedAt:row.checked_at??null,response:storedResponse(row),structure:row.structure},row.request_key));
const publicJob=row=>({id:row.id,state:row.state,documentID:row.document_id,target:row.target,errorCode:row.error_code});


// Internal shared writer discipline, not authentication or a V2 permit. Call
// before any credential/key/session/connection mutation, on the same tx.
// Byte order matches current-auth (SQL COLLATE "C"). NO KEY UPDATE on users
// deliberately permits legacy child-row FK KEY SHARE while excluding every
// cooperating writer and current-auth's FOR UPDATE. User IDs never change.
const authWriterOrder=values=>[...new Set(values)].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
export async function lockAuthWriter(db,{userIDs,credentialDigests=[],keyIDs=[],allTokens=false,allKeys=false,sessions=false}) {
  const owners=authWriterOrder(userIDs),users=new Set(owners),keys=new Map();
  for(const id of owners)await db.query('SELECT id FROM library_users WHERE id=$1 FOR NO KEY UPDATE',[id]);
  const tokenIDs=authWriterOrder([...credentialDigests,...(allTokens?(await db.query('SELECT digest FROM library_tokens WHERE user_id=ANY($1::text[])',[owners])).rows.map(x=>x.digest):[])]);
  for(const id of tokenIDs) {
    const row=await first(db,'SELECT digest,user_id FROM library_tokens WHERE digest=$1 FOR UPDATE',[id]);
    if(row&&!users.has(row.user_id))throw new LibraryError('app_access_revoked',403);
  }
  // User anchors protect enumeration, absent-key registration and owner moves.
  // A stale exact-key owner is refused; never append that new owner's lock.
  const ids=authWriterOrder([...keyIDs,...(allKeys?(await db.query('SELECT key_id FROM app_attest_keys WHERE user_id=ANY($1::text[])',[owners])).rows.map(x=>x.key_id):[])]);
  for(const id of ids) {
    const row=await first(db,'SELECT * FROM app_attest_keys WHERE key_id=$1 FOR UPDATE',[id]);
    if(row&&!users.has(row.user_id))throw new LibraryError('app_access_revoked',403);
    keys.set(id,row);
  }
  if(sessions&&ids.length){
    await db.query('SELECT digest FROM app_auth_sessions WHERE key_id=ANY($1::text[]) ORDER BY digest COLLATE "C" FOR UPDATE',[ids]);
  }
  return {keys};
}

export class SongLibraryStore {
  constructor(db) {this.db=db;}
  async configure({enabled,dailyMicros,monthlyMicros,userDaily=10,userMonthly=50}) {
    if(typeof enabled!=='boolean' || [dailyMicros,monthlyMicros,userDaily,userMonthly].some(x=>!Number.isSafeInteger(x)||x<0)) throw new LibraryError('invalid_budget',400);
    await this.db.query('UPDATE library_settings SET enabled=$1,daily_micros=$2,monthly_micros=$3,user_daily=$4,user_monthly=$5 WHERE id=1',[enabled,dailyMicros,monthlyMicros,userDaily,userMonthly]);
  }
  async createUser(id,token) {
    if(typeof id!=='string'||!id.trim()||id.length>128||typeof token!=='string'||!token) throw new LibraryError('invalid_user',400);
    await this.db.transaction(async db=> {
      await db.query('INSERT INTO library_users(id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
      // A token owner is immutable. Reject a foreign collision before acquiring
      // any foreign credential; keep all existing data semantics on rotation.
      const existing=await first(db,'SELECT user_id FROM library_tokens WHERE digest=$1',[digest(token)]);
      if(existing && existing.user_id!==id) throw new LibraryError('token_collision');
      try { await lockAuthWriter(db,{userIDs:[id],credentialDigests:[digest(token)],allTokens:true}); }
      catch(error) {
        // In this token-only scope the helper's owner refusal is a digest
        // collision discovered after the initial read. Keep createUser's API.
        if(error instanceof LibraryError && error.code==='app_access_revoked')throw new LibraryError('token_collision');
        throw error;
      }
      await db.query('UPDATE library_tokens SET revoked=true WHERE user_id=$1',[id]);
      // An absent digest has no row lock. The unique constraint arbitrates
      // concurrent inserts; only its existing owner may un-revoke that row.
      const issued=await first(db,`INSERT INTO library_tokens(digest,user_id) VALUES($1,$2)
        ON CONFLICT(digest) DO UPDATE SET revoked=false
        WHERE library_tokens.user_id=EXCLUDED.user_id RETURNING digest`,[digest(token),id]);
      if(!issued)throw new LibraryError('token_collision'); // Roll back ALL rotation writes.
    });
  }
  async configureUserAccess(id,{unlimitedGeneration}) {
    if(typeof id!=='string'||!id.trim()||id.length>128||typeof unlimitedGeneration!=='boolean') throw new LibraryError('invalid_user_access',400);
    await this.db.transaction(async db=> {
      // Serialize access changes with generation admission. Token rotation preserves this setting.
      await db.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
      const row=await first(db,'UPDATE library_users SET unlimited_generation=$2 WHERE id=$1 RETURNING id',[id,unlimitedGeneration]);
      if(!row) throw new LibraryError('user_not_found',404);
    });
  }
  async authenticate(token) {
    if(typeof token!=='string') return null;
    return first(this.db,'SELECT u.id FROM library_tokens t JOIN library_users u ON u.id=t.user_id WHERE t.digest=$1 AND NOT t.revoked AND NOT u.disabled AND (t.expires_at IS NULL OR t.expires_at>now())',[digest(token)]);
  }
  async rateLimit(userID) {
    const row=await first(this.db,`INSERT INTO library_rate_windows(user_id,window_start,count)
      VALUES($1,date_trunc('minute',now()),1) ON CONFLICT(user_id,window_start)
      DO UPDATE SET count=library_rate_windows.count+1 RETURNING count`,[userID]);
    if(row.count>60) throw new LibraryError('rate_limited',429);
  }
  async saveSelectedDocument(value,userID) {
    validateSelectedDocument(value);
    return this.db.transaction(async db=>{
      // Account deletion/disable cannot cross registration. Source documents
      // are shared immutably; only this caller's private access is added.
      const user=await first(db,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR SHARE',[userID]);
      if(!user)throw new LibraryError('selected_source_unavailable',404);
      await db.query(`INSERT INTO lyric_documents(id,recording_key,source_hash,selection_revision,response,structure,
        selected_source,model_context,text_revision,timing_revision,reading_revision,translation_identity)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO NOTHING`,
        [value.id,value.recordingKey,value.sourceHash,value.selectionRevision,JSON.stringify(value.response),JSON.stringify(value.structure),
          JSON.stringify(value.selectedSourceCapsule),JSON.stringify(value.modelContext),value.textRevision,value.timingRevision,value.readingRevision,translationIdentity(value)]);
      const row=await first(db,'SELECT * FROM lyric_documents WHERE id=$1',[value.id]);
      if(row.source_hash!==value.sourceHash||canonicalJSON(row.selected_source)!==canonicalJSON(value.selectedSourceCapsule))
        throw new LibraryError('selected_source_collision');
      const saved=document(row);validateSelectedDocument(saved);
      await db.query('INSERT INTO selected_source_access(user_id,document_id) VALUES($1,$2) ON CONFLICT(user_id,document_id) DO NOTHING',[userID,value.id]);
      return saved;
    });
  }
  async assertDocumentAccess(userID,doc) {
    if(!doc?.selectedSourceCapsule&&!doc?.selectedSource)return;
    const access=await first(this.db,`SELECT u.id FROM library_users u WHERE u.id=$1 AND NOT u.disabled
      AND EXISTS(SELECT 1 FROM selected_source_access a WHERE a.user_id=u.id AND a.document_id=$2)`,[userID,doc.id]);
    if(!access)throw new LibraryError('selected_source_unavailable',404);
  }
  async isGenerationDocumentCurrent(doc,automaticRevision) {
    if(!doc?.selectedSourceCapsule&&!doc?.selectedSource)return this.isCurrentDocument(doc.id,automaticRevision);
    try {validateSelectedDocument(doc);}catch {return false;}
    const row=await first(this.db,'SELECT * FROM lyric_documents WHERE id=$1 AND superseded_by IS NULL AND selection_revision=$2',[doc.id,SELECTED_SOURCE_REVISION]);
    try {
      const stored=selectedDocumentFromRow(row);if(!stored)return false;
      validateSelectedDocument(stored);return stored.sourceHash===doc.sourceHash;
    } catch {return false;}
  }
  async saveDocument(value,{replaceID=null,rejectedTimingID=null,lookupOwner=null,exactRequest=false,legacyRequestKey=null,spotifySourceVersion=2,restorePayload=false}={}) {
    // Selected sources use private registration, never automatic request maps.
    if(value.selectedSourceCapsule||value.selectedSource)throw new LibraryError('invalid_source',400);
    const spotify=Boolean(value.sourceCapsule);
    if(spotify) {
      if(!lookupOwner)throw new LibraryError('lookup_superseded');
      const r=value.requestRecording,s=value.sourceCapsule;
      if(!isSpotifyRecording(r))throw new LibraryError('invalid_recording',400);
      const h=spotifyHashes(r,s,value.selectionRevision),binding=spotifyBinding(r,s,value.selectionRevision,value.response,{durable:true});
      if(!permitsSpotifyTiming(value.response,r,spotifySourceVersion)
        ||value.response.metadata.lyric_timing?.corroboration&&value.requestEvidence?.corroborationVerifiedAtMS!==value.response.metadata.corroboration_verified_at_ms
        ||!validSpotifyCandidate(value.requestEvidence?.candidate,r,value.response)||value.requestEvidence?.bilingualArtistBinding!==value.response.metadata.bilingual_artist_binding||value.requestKey!==h.requestHash||value.id!==h.documentID||value.sourceHash!==h.sourceHash||value.recordingKey!==h.recordingKey
        ||value.textRevision!==h.textRevision||value.timingRevision!==h.timingRevision||value.readingRevision!==h.readingRevision
        ||value.requestEvidence?.requestHash!==h.requestHash||value.requestEvidence?.sourceHash!==h.sourceHash
        ||value.canonicalRecordingID!=null||canonicalJSON(value.structure)!==canonicalJSON(s.structure)
        ||canonicalJSON(value.sourceCapsule)!==canonicalJSON(sourceCapsule(value.response))
        ||canonicalJSON(value.requestEvidence.source)!==canonicalJSON(binding.source)||canonicalJSON(value.requestEvidence.match)!==canonicalJSON(binding.match)
        ||canonicalJSON(value.modelContext)!==canonicalJSON(modelContextFromSource(s)))throw new LibraryError('recording_mismatch');
    }
    const pointer=spotify?spotifyLyricPointer(value.requestKey,spotifySourceVersion):value.requestKey;
    return this.db.transaction(async db=> {
      if(lookupOwner) {
        const lease=await lockLookup(db,pointer,value.selectionRevision,lookupOwner);
        if(!lease) throw new LibraryError('lookup_superseded');
      }
      const {song_details,provider_translation,...boundResponse}=value.response;
      // The immutable document never carries a dialect estimate (document.js).
      const lyricResponse=withoutProviderDialect(boundResponse).response;
      // The same immutable sheet can qualify under different sets of examined
      // artist profiles. That admission belongs only to its request pointer.
      if(lyricResponse.metadata?.bilingual_artist_binding!==undefined||lyricResponse.metadata?.corroboration_check!==undefined) {
        lyricResponse.metadata={...lyricResponse.metadata};
        delete lyricResponse.metadata.bilingual_artist_binding;
        delete lyricResponse.metadata.corroboration_check;
      }
      await db.query(`INSERT INTO lyric_documents(id,recording_key,source_hash,selection_revision,response,structure,translation_identity)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,[value.id,value.recordingKey,value.sourceHash,value.selectionRevision,JSON.stringify(lyricResponse),JSON.stringify(value.structure),translationIdentity(value)]);
      if(spotify) {
        await db.query(`UPDATE lyric_documents SET source_capsule=$2,model_context=$3,text_revision=$4,timing_revision=$5,reading_revision=$6
          WHERE id=$1 AND source_capsule IS NULL`,[value.id,JSON.stringify(value.sourceCapsule),JSON.stringify(value.modelContext),value.textRevision,value.timingRevision,value.readingRevision]);
      }
      if(!spotify&&hasVocalTiming(value.response)){
        await db.query(`UPDATE lyric_documents SET text_revision=$2,timing_revision=$3,reading_revision=$4
          WHERE id=$1 AND timing_revision IS NULL`,[value.id,value.textRevision,value.timingRevision,value.readingRevision]);
      }
      if(value.canonicalRecordingID) {
        await db.query(`UPDATE lyric_documents SET canonical_recording_id=$2,text_revision=$3,timing_revision=$4,reading_revision=$5 WHERE id=$1 AND canonical_recording_id IS NULL`,
          [value.id,value.canonicalRecordingID,value.textRevision,value.timingRevision,value.readingRevision]);
      }
      if(value.canonicalRecordingID&&!exactRequest) {
        const proof=value.response.metadata.catalog_resolution;
        for(const item of proof.catalog_items??[]) {
          await db.query(`INSERT INTO catalog_recording_bindings(catalog_id,storefront,canonical_recording_id,evidence)
            VALUES($1,$2,$3,$4) ON CONFLICT(catalog_id,storefront) DO UPDATE SET canonical_recording_id=$3,evidence=$4,checked_at=now()`,
            [item.catalog_id,item.storefront,value.canonicalRecordingID,JSON.stringify(proof)]);
        }
        // An untimed repair may only displace the head it found invalid.
        // Compare against the current pointer after acquiring the row lock.
        const rejectedHead=lookupOwner&&rejectedTimingID===replaceID?rejectedTimingID:null;
        await db.query(`INSERT INTO recording_lyric_heads(canonical_recording_id,selection_revision,document_id)
          VALUES($1,$2,$3) ON CONFLICT(canonical_recording_id,selection_revision) DO UPDATE SET document_id=$3,checked_at=now()
          WHERE $4 OR CASE WHEN $5::text IS NOT NULL THEN recording_lyric_heads.document_id=$5
            ELSE NOT EXISTS(SELECT 1 FROM lyric_documents d WHERE d.id=recording_lyric_heads.document_id
              AND (d.response->'quality'->>'synced')::boolean) END`,
          [value.canonicalRecordingID,value.selectionRevision,value.id,value.response.quality.synced===true,rejectedHead]);
      }
      await db.query(`INSERT INTO lyric_document_extras(document_id,song_details,provider_translation)
        VALUES($1,$2,$3) ON CONFLICT(document_id) DO UPDATE SET song_details=$2,provider_translation=$3,checked_at=now()`,
        [value.id,JSON.stringify(song_details??null),JSON.stringify(provider_translation??null)]);
      await db.query(`INSERT INTO lyric_requests(request_key,selection_revision,document_id) VALUES($1,$2,$3)
        ON CONFLICT(request_key,selection_revision) DO NOTHING`,[pointer,value.selectionRevision,value.id]);
      if(replaceID && lookupOwner) await db.query(`UPDATE lyric_requests SET document_id=$3,checked_at=now()
        WHERE request_key=$1 AND selection_revision=$2 AND document_id=$4 AND EXISTS
          (SELECT 1 FROM lyric_lookups WHERE request_key=$1 AND selection_revision=$2 AND owner=$5 AND expires_at>now())`,
        [pointer,value.selectionRevision,value.id,replaceID,lookupOwner]);
      // The recomputed content ID and revisions were verified above. A fresh
      // acquisition may repair damaged bytes under that same ID while keeping
      // all dependent learning and translation references attached.
      if(spotify&&restorePayload&&lookupOwner&&replaceID===value.id) {
        await db.query(`UPDATE lyric_documents SET response=$2,structure=$3,source_capsule=$4,
          model_context=$5,text_revision=$6,timing_revision=$7,reading_revision=$8
          WHERE id=$1 AND recording_key=$9 AND source_hash=$10 AND selection_revision=$11
          AND EXISTS (SELECT 1 FROM lyric_requests WHERE request_key=$12 AND selection_revision=$11 AND document_id=$1)`,
          [value.id,JSON.stringify(lyricResponse),JSON.stringify(value.structure),JSON.stringify(value.sourceCapsule),
            JSON.stringify(value.modelContext),value.textRevision,value.timingRevision,value.readingRevision,
            value.recordingKey,value.sourceHash,value.selectionRevision,pointer]);
      }
      if(!spotify && replaceID && lookupOwner && replaceID!==value.id) {
        if(legacyRequestKey) {
          // This lease only owns its scoped pointer. Retire a replaced legacy
          // pointer so it cannot keep admitting generation for the old source.
          await db.query(`DELETE FROM lyric_requests WHERE request_key=$5 AND selection_revision=$2 AND document_id=$4 AND EXISTS
            (SELECT 1 FROM lyric_requests WHERE request_key=$1 AND selection_revision=$2 AND document_id=$3)`,
            [pointer,value.selectionRevision,value.id,replaceID,legacyRequestKey]);
        } else if(!exactRequest) {
          await db.query(`UPDATE lyric_requests SET document_id=$3,checked_at=now()
            WHERE selection_revision=$2 AND document_id=$4 AND EXISTS
              (SELECT 1 FROM lyric_requests WHERE request_key=$1 AND selection_revision=$2 AND document_id=$3)`,
            [pointer,value.selectionRevision,value.id,replaceID]);
        }
      }
      if(spotify) {
        // Only the locked, unexpired lease may publish evidence for this exact
        // requestHash + selectionRevision and its actually associated source.
        await db.query(`UPDATE lyric_requests SET request_recording=$4,request_evidence=$5,checked_at=now()
          WHERE request_key=$1 AND selection_revision=$2 AND document_id=$3 AND EXISTS
            (SELECT 1 FROM lyric_lookups WHERE request_key=$1 AND selection_revision=$2 AND owner=$6 AND expires_at>now())`,
          [pointer,value.selectionRevision,value.id,JSON.stringify(value.requestRecording),JSON.stringify(value.requestEvidence),lookupOwner]);
      }
      return document(await first(db,`SELECT d.*,r.checked_at,r.selection_revision AS selection_revision,r.request_key,r.request_recording,r.request_evidence,x.song_details,x.provider_translation FROM lyric_requests r JOIN lyric_documents d ON d.id=r.document_id LEFT JOIN lyric_document_extras x ON x.document_id=d.id
        WHERE r.request_key=$1 AND r.selection_revision=$2`,[pointer,value.selectionRevision]));
    });
  }
  // The pointer's dialect pair alone (request_evidence.providerDialect and
  // .providerEvidence), for a Spotify refresh that reused its cross-release
  // proof and so saves nothing else. Only the lookup lease may write it; the
  // pointer's checked time and the rest of its evidence stay as they were. A
  // pair that does not apply to this document (source, analysed text, lines)
  // is withdrawn instead.
  async saveProviderDialect(value,{lookupOwner=null,spotifySourceVersion=2}={}) {
    if(!value.sourceCapsule||!value.requestRecording||!lookupOwner)throw new LibraryError('lookup_superseded');
    const pointer=spotifyLyricPointer(value.requestKey,spotifySourceVersion),{providerDialect,providerEvidence}=value.requestEvidence??{};
    const pair={providerDialect,...(providerEvidence!==undefined?{providerEvidence}:{})};
    const stored=providerDialect!==undefined&&validProviderDialectPair(pair,value.response)?JSON.stringify(pair):null;
    return this.db.transaction(async db=> {
      const lease=await lockLookup(db,pointer,value.selectionRevision,lookupOwner);
      if(!lease) throw new LibraryError('lookup_superseded');
      await db.query(`UPDATE lyric_requests SET request_evidence=(request_evidence-'providerDialect'-'providerEvidence')||COALESCE($4::jsonb,'{}'::jsonb)
        WHERE request_key=$1 AND selection_revision=$2 AND document_id=$3 AND request_evidence IS NOT NULL`,
        [pointer,value.selectionRevision,value.id,stored]);
      return document(await first(db,`SELECT d.*,r.checked_at,r.selection_revision AS selection_revision,r.request_key,r.request_recording,r.request_evidence,x.song_details,x.provider_translation FROM lyric_requests r JOIN lyric_documents d ON d.id=r.document_id LEFT JOIN lyric_document_extras x ON x.document_id=d.id
        WHERE r.request_key=$1 AND r.selection_revision=$2`,[pointer,value.selectionRevision]));
    });
  }
  async documentForRequest(key,revision) {
    return document(await first(this.db,`SELECT d.*,r.checked_at,r.selection_revision AS selection_revision,r.request_key,r.request_recording,r.request_evidence,x.song_details,x.provider_translation FROM lyric_requests r JOIN lyric_documents d ON d.id=r.document_id LEFT JOIN lyric_document_extras x ON x.document_id=d.id
      WHERE r.request_key=$1 AND r.selection_revision=$2`,[key,revision]));
  }
  // Old immutable references remain readable. Admission checks separately reject
  // retired sources, so reading a saved translation never starts fresh paid work.
  async document(id) {
    const row=await first(this.db,`SELECT d.*,x.song_details,x.provider_translation,a.response AS archived_response,a.structure AS archived_structure
      FROM lyric_documents d LEFT JOIN lyric_document_extras x ON x.document_id=d.id LEFT JOIN lyric_source_archives a ON a.document_id=d.id WHERE d.id=$1`,[id]);
    if(row?.superseded_by) {
      if(!row.archived_response?.lines?.length || !row.archived_structure?.occurrences?.length)return null;
      row.response=row.archived_response;row.structure=row.archived_structure;
    }
    return document(row);
  }
  async bindRecordingHead(request,key,revision,lookupOwner) {
    if(isSpotifyRecording(request)||!request.storefront)return null;
    return this.db.transaction(async db=>{
      if(!lookupOwner||!await lockLookup(db,key,revision,lookupOwner))throw new LibraryError('lookup_superseded');
      const row=await first(db,`SELECT d.*,h.checked_at,h.selection_revision,x.song_details,x.provider_translation,b.evidence
        FROM catalog_recording_bindings b JOIN recording_lyric_heads h ON h.canonical_recording_id=b.canonical_recording_id
        JOIN lyric_documents d ON d.id=h.document_id LEFT JOIN lyric_document_extras x ON x.document_id=d.id
        WHERE b.catalog_id=$1 AND b.storefront=$2 AND h.selection_revision=$3 AND b.checked_at>now()-interval '1 day'
          AND d.superseded_by IS NULL`,[request.catalog_id,request.storefront,revision]);
      if(!row||hasHanLyricText(row.response))return null;
      // Metadata validation is replayed by the resolver before new bindings are
      // created; this path accepts only a previously checked request signature.
      const proof=row.evidence;
      const original=proof?.accepted_request;
      if(!original || original.catalog_id!==request.catalog_id || original.artist!==request.artist || original.title!==request.title
        || original.album!==request.album || original.duration!==request.duration)return null;
      await db.query(`INSERT INTO lyric_requests(request_key,selection_revision,document_id,checked_at) VALUES($1,$2,$3,$4)
        ON CONFLICT(request_key,selection_revision) DO NOTHING`,[key,revision,row.id,row.checked_at]);
      return document({...row,request_key:key});
    });
  }
  async isCurrentDocument(id,revision) {
    return !!await first(this.db,'SELECT 1 FROM lyric_requests WHERE document_id=$1 AND selection_revision=$2 LIMIT 1',[id,revision]);
  }
  async claimLookup(key,revision) {
    const owner=randomUUID();
    const row=await first(this.db,`INSERT INTO lyric_lookups(request_key,selection_revision,owner,expires_at)
      VALUES($1,$2,$3,now()+interval '30 seconds') ON CONFLICT(request_key,selection_revision)
      DO UPDATE SET owner=$3,expires_at=now()+interval '30 seconds' WHERE lyric_lookups.expires_at<now() RETURNING owner`,[key,revision,owner]);
    return row?.owner??null;
  }
  async releaseLookup(key,revision,owner) { await this.db.query('DELETE FROM lyric_lookups WHERE request_key=$1 AND selection_revision=$2 AND owner=$3',[key,revision,owner]); }
  async translation(documentID,target) {
    const doc=await this.document(documentID);if(!doc)return null;
    const row=await reusableTranslation(this.db,doc,target);
    return row && {...row.content,id:row.id,recipe:row.recipe,target:row.target,documentID:row.document_id,sourceHash:row.source_hash,notesLanguage:row.target};
  }
  async existingTranslationJob(doc,target) {
    const prior=await first(this.db,`SELECT j.* FROM translation_jobs j WHERE j.document_id=$1 AND j.target=$2
      UNION ALL SELECT j.* FROM translation_generation_keys k JOIN translation_jobs j ON j.id=k.job_id
      WHERE k.identity=$3 AND k.target=$2 LIMIT 1`,[doc.id,target,translationIdentity(doc)]);
    if(!prior)return null;
    const job=await jobForDocument(this.db,prior,doc.id);
    return this.job(job.id);
  }
  publishRevision(args) { return publishRevision(this.db,args); }
  rollbackRevision(args) { return publishRevision(this.db,args,{rollback:true}); }
  revisions(documentID,target) { return revisions(this.db,documentID,target); }
  budget() { return budget(this.db); }
  configureReviews(args) { return configureReviews(this.db,args); }
  reserveReview(args) { return reserveReview(this.db,args); }
  claimReviewOperation(id) { return claimReviewOperation(this.db,id); }
  finishReviewOperation(id,args) { return finishReviewOperation(this.db,id,args); }
  releaseReviewOperation(id) { return releaseReviewOperation(this.db,id); }
  async reserve({userID,documentID,target,recipe,reservedMicros,generationRequest=null,allowGeneration=false,fast:wantsFast=false}) {
    if(canonicalTarget(target)!==target||typeof recipe!=='string'||!recipe||!Number.isSafeInteger(reservedMicros)||reservedMicros<=0) throw new LibraryError('invalid_generation',400);
    return this.db.transaction(async db=> {
      // All admission decisions use the same locked row: cached, coalesced, quota and spend checks
      // therefore agree across instances. The lock is released BEFORE contacting any provider.
      const settings=await first(db,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings) throw new LibraryError('store_unavailable',503);
      const sourceRow=await first(db,'SELECT * FROM lyric_documents WHERE id=$1',[documentID]);
      const doc=document(sourceRow),selected=Boolean(sourceRow?.selected_source);
      // Lock order is settings -> account. Membership admission reuses this
      // account lock and never acquires membership_settings, avoiding deletion's
      // membership_settings -> account order becoming a cycle.
      const user=await first(db,'SELECT id,unlimited_generation,access_kind FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[userID]);
      const tx=new SongLibraryStore(db);
      if(selected)await tx.assertDocumentAccess(userID,doc);
      if(sourceRow?.superseded_by)throw new LibraryError('source_revision_superseded');
      if(!user) throw new LibraryError('unauthorized',401);
      if(!doc)throw new LibraryError('document_not_found',404);
      if(selected&&!await tx.isGenerationDocumentCurrent(doc))throw new LibraryError('source_revision_superseded');
      const identity=translationIdentity(doc);
      const saved=await reusableTranslation(db,doc,target);
      if(saved) return {kind:'ready',translation:{...saved.content,id:saved.id,recipe:saved.recipe,target:saved.target,documentID:saved.document_id,sourceHash:saved.source_hash,notesLanguage:saved.target}};
      const prior=await first(db,`SELECT j.* FROM translation_jobs j WHERE j.document_id=$1 AND j.target=$2
        UNION ALL SELECT j.* FROM translation_generation_keys k JOIN translation_jobs j ON j.id=k.job_id
        WHERE k.identity=$3 AND k.target=$2 LIMIT 1`,[documentID,target,identity]);
      if(prior) return {kind:prior.state==='queued'||prior.state==='running'?'pending':prior.state,job:await jobForDocument(db,prior,documentID)};
      if(selected?allowGeneration!==true:user.access_kind!=='beta'&&!allowGeneration)throw new LibraryError('generation_required');
      if(!settings.enabled) throw new LibraryError('generation_disabled',503);
      // An uncertain completed attempt retains its spending reservation and can
      // never redispatch, but must not block unrelated learning forever.
      const active=await first(db,"SELECT id FROM translation_jobs WHERE user_id=$1 AND state IN ('queued','running') UNION ALL SELECT id FROM study_explanations WHERE user_id=$1 AND state IN ('queued','running') LIMIT 1",[userID]);
      if(active) throw new LibraryError('user_busy',429);
      // The member's Fast choice applies to any new generation, tapped or automatic.
      // Access-code accounts stay on Standard, as in the app.
      let fast=wantsFast&&allowGeneration&&generationRequest?.model===MODEL&&user.access_kind!=='beta'&&await hasActivePro(db,userID);
      const fastRequest=fast?{...generationRequest,service_tier:'fast'}:null,fastMicros=fast?reservationMicros(fastRequest):0;
      // Every refusal below is decided for the Standard job, which Fast falls back to.
      checkEmergencyBudget(settings,await budget(db),reservedMicros);
      if(!user.unlimited_generation) {
        const counts=await first(db,`SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS daily,
          count(*) AS monthly FROM (SELECT user_id,created_at FROM translation_jobs UNION ALL SELECT user_id,created_at FROM study_explanations UNION ALL SELECT j.user_id,r.created_at FROM translation_retry_requests r JOIN translation_jobs j ON j.id=r.job_id) attempts WHERE user_id=$1 AND created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,[userID]);
        if(user.access_kind==='beta'&&(Number(counts.daily)>=settings.user_daily || Number(counts.monthly)>=settings.user_monthly)) throw new LibraryError('generation_allowance_exhausted',429);
        checkBudget(settings,await budget(db),reservedMicros);
      }
      // Fast needs room for its larger reservation in the same budgets. Without it the job runs on Standard.
      if(fast) {
        try {
          const totals=await budget(db);
          if(user.unlimited_generation)checkEmergencyBudget(settings,totals,fastMicros);else checkBudget(settings,totals,fastMicros);
        } catch(error) {
          if(!(error instanceof LibraryError))throw error;
          fast=false;
        }
      }
      const id=randomUUID();
      // An allowance that covers a Standard translation but not a Fast one gets the Standard tier.
      fast=(await reserveMemberUsage(db,userID,id,'translation',{fast})).fast;
      const admittedRequest=fast?fastRequest:generationRequest,admittedMicros=fast?fastMicros:reservedMicros;
      const row=await first(db,`INSERT INTO translation_jobs(id,document_id,target,recipe,user_id,state,reserved_micros,accounted_micros,generation_request)
        VALUES($1,$2,$3,$4,$5,'queued',$6,$6,$7) RETURNING *`,[id,documentID,target,recipe,userID,admittedMicros,admittedRequest?JSON.stringify(admittedRequest):null]);
      if(identity)await db.query('INSERT INTO translation_generation_keys(identity,target,job_id) VALUES($1,$2,$3) ON CONFLICT(identity,target) DO NOTHING',[identity,target,row.id]);
      return {kind:'created',job:publicJob(row)};
    });
  }
  async claim(id) {
    // A running/unknown job is never reclaimed: the provider may already have charged it.
    return this.db.transaction(async db=>{
      const settings=await first(db,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');if(!settings?.enabled)return null;
      checkEmergencyBudget(settings,await budget(db));
      const job=await first(db,'SELECT * FROM translation_jobs WHERE id=coalesce((SELECT job_id FROM translation_job_aliases WHERE id=$1),$1)',[id]);
      if(!job||job.state!=='queued')return null;
      const doc=document(await first(db,'SELECT * FROM lyric_documents WHERE id=$1',[job.document_id]));
      if(doc?.selectedSourceCapsule||doc?.selectedSource) {
        const user=await first(db,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[job.user_id]);
        if(!user)return null;
        const tx=new SongLibraryStore(db);
        try {await tx.assertDocumentAccess(job.user_id,doc);}catch(error){if(error.code==='selected_source_unavailable')return null;throw error;}
        if(!await tx.isGenerationDocumentCurrent(doc))return null;
      }
      return first(db,`UPDATE translation_jobs SET state='running',started_at=now()
        WHERE id=coalesce((SELECT job_id FROM translation_job_aliases WHERE id=$1),$1) AND state='queued'
        AND EXISTS(SELECT 1 FROM library_users u WHERE u.id=translation_jobs.user_id AND NOT u.disabled) RETURNING *`,[id]);
    });
  }
  async complete(id,content,actualMicros,response,attempt=null) {
    return this.finish(id,{content,actualMicros,response,state:'ready',errorCode:null,attempt});
  }
  async fail(id,errorCode,actualMicros,response=null,attempt=null) {
    return this.finish(id,{actualMicros,response,state:actualMicros===null?'unknown':'failed',errorCode,attempt});
  }
  async finish(id,{content,actualMicros,response,state,errorCode,attempt=null}) {
    if(actualMicros!==null && (!Number.isSafeInteger(actualMicros)||actualMicros<0)) throw new LibraryError('invalid_usage',500);
    return this.db.transaction(async db=> {
      await db.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
      const job=await first(db,"SELECT * FROM translation_jobs WHERE id=$1 AND state='running' AND ($2::integer IS NULL OR attempt=$2) FOR UPDATE",[id,attempt]);
      if(!job) return;
      const charged=actualMicros ?? Number(job.reserved_micros);
      if(errorCode==='provider_configuration_changed') await db.query('UPDATE library_settings SET enabled=false WHERE id=1');
      if(charged>Number(job.reserved_micros)) {
        await db.query('UPDATE library_settings SET enabled=false WHERE id=1');
        state='failed';errorCode='cost_reservation_exceeded';
      }
      if(state==='ready') await db.query(`INSERT INTO song_translations(id,document_id,target,recipe,content) VALUES($1,$2,$3,$4,$5)`,[id,job.document_id,job.target,job.recipe,JSON.stringify(content)]);
      await db.query(`UPDATE translation_jobs SET state=$2,accounted_micros=$3,error_code=$4,provider_response=$5,finished_at=now(),cost_final=$6 WHERE id=$1`,[id,state,charged,errorCode,JSON.stringify(response),actualMicros!==null]);
      await settleMemberUsage(db,id,state==='ready',{standardTier:job.generation_request?.service_tier==='fast'&&response?.service_tier==='default'});
    });
  }
  async job(id) {
    const alias=await first(this.db,'SELECT * FROM translation_job_aliases WHERE id=$1',[id]);
    const jobID=alias?.job_id??id;
    // A crashed worker is visible as unknown after its execution window. Its reservation remains.
    await this.db.query("UPDATE translation_jobs SET state='unknown',error_code='worker_interrupted' WHERE id=$1 AND state='running' AND started_at<now()-interval '6 minutes'",[jobID]);
    const row=await first(this.db,'SELECT * FROM translation_jobs WHERE id=$1',[jobID]);
    if(row?.state==='unknown')await settleMemberUsage(this.db,jobID,false);
    return row && {...publicJob(row),id,documentID:alias?.document_id??row.document_id};
  }
  async jobDocumentID(id) {
    const row=await first(this.db,`SELECT document_id FROM translation_job_aliases WHERE id=$1
      UNION ALL SELECT document_id FROM translation_jobs WHERE id=$1 LIMIT 1`,[id]);
    return row?.document_id??null;
  }
  async usage() { return first(this.db,`SELECT coalesce(sum(accounted_micros),0) AS accounted_micros,
    count(*) FILTER(WHERE kind='generation') AS jobs,count(*) FILTER(WHERE kind<>'generation') AS review_operations FROM library_spend_operations`); }
  async report({userID,documentID,translationID=null,sourceID,category,detail}) {
    if(typeof documentID!=='string'||typeof sourceID!=='string'||
      (translationID!==null&&(typeof translationID!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(translationID))))
      throw new LibraryError('invalid_report',400);
    const doc=await this.document(documentID);
    if(!doc||!doc.structure.occurrences.some(x=>x.sourceID===sourceID)||!['lyrics','translation','pronunciation','timing'].includes(category)||typeof detail!=='string'||!detail.trim()||detail.length>2000) throw new LibraryError('invalid_report',400);
    if(translationID) {
      const row=await first(this.db,`SELECT r.id FROM translation_revisions r JOIN translation_document_bindings b ON b.translation_id=r.translation_id
        WHERE r.id=$1 AND b.document_id=$2`,[translationID,documentID]);
      if(!row) throw new LibraryError('invalid_report',400);
    }
    const fingerprint=digest([userID,documentID,translationID,sourceID,category,detail.trim()]);
    return this.db.transaction(async db=> {
      await db.query('SELECT id FROM library_users WHERE id=$1 FOR UPDATE',[userID]);
      await new SongLibraryStore(db).assertDocumentAccess(userID,doc);
      const prior=await first(db,'SELECT id,status FROM correction_reports WHERE fingerprint=$1',[fingerprint]);
      if(prior) return prior;
      const count=await first(db,"SELECT count(*) AS n FROM correction_reports WHERE user_id=$1 AND created_at>=now()-interval '1 day'",[userID]);
      if(Number(count.n)>=20) throw new LibraryError('report_allowance_exhausted',429);
      return first(db,`INSERT INTO correction_reports(id,user_id,document_id,translation_id,source_id,category,detail,fingerprint)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status`,[randomUUID(),userID,documentID,translationID,sourceID,category,detail.trim(),fingerprint]);
    });
  }
}
