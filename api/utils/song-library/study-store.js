import {randomUUID} from 'node:crypto';
import {LibraryError,SongLibraryStore} from './store.js';
import {selectedDocumentFromRow} from './selected-source.js';
import {budget,checkBudget,checkEmergencyBudget,settleSubmittedOperation} from './spending.js';
import {reserveMemberUsage,settleMemberUsage} from '../membership/store.js';
const first=async(db,sql,args=[])=> (await db.query(sql,args)).rows[0]??null;
export const publicExplanation=row=>({id:row.id,documentID:row.document_id,translationID:row.revision_id,sourceID:row.source_id,
  lower:row.lower_offset,upper:row.upper_offset,recipe:row.recipe,...row.content,
  ...(row.contract_version===2?{contractVersion:2,explanationLanguage:row.explanation_language,studyText:row.study_text,
    selection:{offsetUnit:'grapheme',ranges:[{lower:row.lower_offset,upper:row.upper_offset}],textHash:row.selection_text_hash}}:{})});
export async function existingExplanation(database,key) {
  return database.transaction(async db=>{
    // The worker has five minutes. After six, never submit its provider work
    // again; retain its money reservation but return the unusable allowance.
    const interrupted=await first(db,`UPDATE study_explanations e SET state='unknown',error_code='worker_interrupted'
      FROM library_spend_operations o WHERE e.cache_key=$1 AND e.state='running'
      AND o.id=e.id AND o.submitted_at<now()-interval '6 minutes' RETURNING e.id`,[key]);
    if(interrupted) {
      await db.query("UPDATE library_spend_operations SET state='unknown',error_code='worker_interrupted' WHERE id=$1 AND state='submitted'",[interrupted.id]);
      await settleMemberUsage(db,interrupted.id,false);
    }
    return first(db,'SELECT * FROM study_explanations WHERE cache_key=$1',[key]);
  });
}
// use is explanation (one selection) or line (a study-line job); batch prices a
// line as part of one Prepare nearby lines quote.
export async function reserveExplanation(database,{key,doc,translation,selection,recipe,userID,amount,explanationLanguage='en',generationRequest=null,allowGeneration=false,use='explanation',batch=null}) {
  return database.transaction(async db=>{
    const settings=await first(db,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
    const stored=await first(db,'SELECT * FROM lyric_documents WHERE id=$1',[doc.id]),selected=Boolean(stored?.selected_source);
    let user;
    if(selected) {
      // Access precedes every prior/cache path and remains fenced against
      // account deletion through the rest of this admission transaction.
      user=await first(db,'SELECT id,unlimited_generation,access_kind FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[userID]);
      const tx=new SongLibraryStore(db);doc=selectedDocumentFromRow(stored);
      await tx.assertDocumentAccess(userID,doc);
      if(!await tx.isGenerationDocumentCurrent(doc))throw new LibraryError('source_revision_superseded');
    }
    if(stored?.superseded_by)throw new LibraryError('source_revision_superseded');
    const prior=await first(db,'SELECT * FROM study_explanations WHERE cache_key=$1',[key]);
    if(prior)return {created:false,row:prior};
    if(!settings?.enabled)throw new LibraryError('generation_disabled',503);
    user??=await first(db,'SELECT id,unlimited_generation,access_kind FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[userID]);
    if(!user)throw new LibraryError('unauthorized',401);
    if(selected?allowGeneration!==true:user.access_kind!=='beta'&&!allowGeneration)throw new LibraryError('generation_required');
    if(translation) {
      const head=await first(db,`SELECT h.revision_id FROM translation_heads h JOIN song_translations t ON t.id=h.translation_id
        JOIN translation_document_bindings b ON b.translation_id=t.id WHERE b.document_id=$1 AND t.target=$2 FOR UPDATE OF t`,[doc.id,translation.target??'en']);
      if(head?.revision_id!==translation.id)throw new LibraryError('translation_revision_superseded');
    }
    const active=await first(db,`SELECT id FROM translation_jobs WHERE user_id=$1 AND state IN ('queued','running')
      UNION ALL SELECT id FROM study_explanations WHERE user_id=$1 AND state IN ('queued','running') LIMIT 1`,[userID]);
    if(active)throw new LibraryError('user_busy',429);
    checkEmergencyBudget(settings,await budget(db),amount);
    if(!user.unlimited_generation) {
      const counts=await first(db,`SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS daily,count(*) AS monthly
        FROM (SELECT user_id,created_at FROM translation_jobs UNION ALL SELECT user_id,created_at FROM study_explanations UNION ALL SELECT j.user_id,r.created_at FROM translation_retry_requests r JOIN translation_jobs j ON j.id=r.job_id) attempts
        WHERE user_id=$1 AND created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,[userID]);
      if(user.access_kind==='beta'&&(Number(counts.daily)>=settings.user_daily||Number(counts.monthly)>=settings.user_monthly))throw new LibraryError('generation_allowance_exhausted',429);
      checkBudget(settings,await budget(db),amount);
    }
    const id=randomUUID();
    await reserveMemberUsage(db,userID,id,use,{batch});
    const row=await first(db,`INSERT INTO study_explanations(id,cache_key,document_id,revision_id,source_id,lower_offset,upper_offset,recipe,user_id,state,contract_version,explanation_language,study_text,selection_text_hash,generation_request)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',$10,$11,$12,$13,$14) RETURNING *`,[id,key,doc.id,translation?.id??null,selection.sourceID,selection.lower,selection.upper,recipe,userID,selection.studyText?2:1,explanationLanguage,selection.studyText?JSON.stringify(selection.studyText):null,selection.textHash??null,generationRequest?JSON.stringify(generationRequest):null]);
    await db.query(`INSERT INTO library_spend_operations(id,operation_key,kind,explanation_id,state,reserved_micros,accounted_micros)
      VALUES($1,$2,'study_explanation',$1,'reserved',$3,$3)`,[id,`study:${key}`,amount]);
    return {created:true,row};
  });
}
export async function claimExplanation(database,id) {
  return database.transaction(async db=>{
    const settings=await first(db,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');if(!settings?.enabled)return false;
    checkEmergencyBudget(settings,await budget(db));
    const explanation=await first(db,'SELECT * FROM study_explanations WHERE id=$1',[id]);
    if(!explanation||explanation.state!=='queued')return false;
    const stored=await first(db,'SELECT * FROM lyric_documents WHERE id=$1',[explanation.document_id]);
    if(stored?.selected_source) {
      const user=await first(db,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[explanation.user_id]);
      if(!user)return false;
      const tx=new SongLibraryStore(db),doc=selectedDocumentFromRow(stored);
      try {await tx.assertDocumentAccess(explanation.user_id,doc);}catch(error){if(error.code==='selected_source_unavailable')return false;throw error;}
      if(!await tx.isGenerationDocumentCurrent(doc))return false;
    }
    const row=await first(db,"UPDATE study_explanations SET state='running' WHERE id=$1 AND state='queued' AND EXISTS(SELECT 1 FROM library_users u WHERE u.id=study_explanations.user_id AND NOT u.disabled) RETURNING id",[id]);if(!row)return false;
    await db.query("UPDATE library_spend_operations SET state='submitted',submitted_at=now() WHERE id=$1 AND state='reserved'",[id]);return true;
  });
}
export async function finishExplanation(database,id,{content=null,actualMicros=null,response=null,errorCode=null}) {
  await database.transaction(async db=>{
    await db.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
    // Recovery locks the Study row before touching spend. A late completion
    // can reconcile a provider charge, while its published state stays final.
    const row=await first(db,'SELECT state FROM study_explanations WHERE id=$1 FOR UPDATE',[id]);
    if(!row)throw new LibraryError('operation_not_found',404);
    const settledError=await settleSubmittedOperation(db,id,{actualMicros,providerID:response?.id??null,errorCode});
    if(row.state!=='running')return;
    const ready=content!==null&&actualMicros!==null&&settledError===null;
    const state=ready?'ready':actualMicros===null?'unknown':'failed';
    await db.query('UPDATE study_explanations SET state=$2,content=$3,error_code=$4 WHERE id=$1',
      [id,state,ready?JSON.stringify(content):null,settledError]);
    await settleMemberUsage(db,id,ready);
  });
}
