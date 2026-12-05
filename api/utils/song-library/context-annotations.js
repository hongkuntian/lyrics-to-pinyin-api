import {createHash,randomUUID} from 'node:crypto';
import {modelNames} from './model-context.js';
import {hasEmbeddedLyricCredits} from '../lyric-annotations.js';
import {budget,checkBudget,settleSubmittedOperation} from './spending.js';
import {LibraryError,SongLibraryStore} from './store.js';
import {ANNOTATION_RECIPE,generateContextAnnotations,validateAnnotation,validateAnnotationLanguage} from './context-annotation-model.js';

const first=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0];
const sha256=text=>createHash('sha256').update(text).digest('hex');
const noteID=anchors=>sha256(JSON.stringify(anchors.map(a=>[a.sourceID,a.lower,a.upper]).sort()));
const utcDay="(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
const utcMonth="(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
// Covers model responses, retrieved tokens, and up to six web-tool calls.
const reservedMicros=150_000;
const leaseWindow="interval '6 minutes'";
const expired="started_at<=clock_timestamp()-"+leaseWindow;
const revisionFormat=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const validLimit=(value,fallback)=>typeof value==='string'&&/^\d{1,6}$/u.test(value)?Number(value):fallback;

export function annotationLimits(env=process.env) {
  return {enabled:env.LYRICA_CONTEXT_ANNOTATIONS_ENABLED==='1',
    daily:validLimit(env.LYRICA_CONTEXT_ANNOTATIONS_DAILY,100),
    monthly:validLimit(env.LYRICA_CONTEXT_ANNOTATIONS_MONTHLY,2000)};
}

function eligible(doc) {
  const {quality,song}=doc.response;
  const occurrences=doc.structure.occurrences;
  if(doc.selectedSource||doc.selectedSourceCapsule||quality.partial||quality.instrumental||!song.language||
    !occurrences.length||occurrences.length>350||
    occurrences.reduce((size,row)=>size+Buffer.byteLength(row.lyricText),0)>32_000||hasEmbeddedLyricCredits(doc.response))return false;
  try {modelNames(doc);}catch {return false;}
  return true;
}

async function lockDocument(db,doc,{archived=false}={}) {
  return first(db,`SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2
    AND ($3 OR superseded_by IS NULL) FOR SHARE`,[doc.id,doc.sourceHash,archived]);
}
const byDocument='document_id=$1 AND language=$2';
const lockSet=(db,id)=>first(db,`SELECT *,eligible_at<=now() AS due
  FROM context_annotation_sets WHERE id=$1 FOR UPDATE`,[id]);

async function putRevision(db,id,doc,language,origin,rawNotes,audit=null) {
  const notes=validateAnnotation(doc,rawNotes).map(note=>({id:noteID(note.anchors),...note}));
  validateAnnotationLanguage(notes,language,doc);
  const revision=randomUUID();
  const inserted=await first(db,`INSERT INTO context_annotation_revisions(id,set_id,origin,content,recipe,audit)
    SELECT $1,$2,$3,$4,$5,$6 FROM context_annotation_sets WHERE id=$2
    AND ($3='editorial' OR started_at>clock_timestamp()-${leaseWindow}) RETURNING id`,
    [revision,id,origin,JSON.stringify(notes),origin==='automatic'?ANNOTATION_RECIPE:null,JSON.stringify(audit)]);
  if(!inserted)return null;
  await db.query('UPDATE context_annotation_sets SET current_revision=$2 WHERE id=$1',[id,revision]);
  return revision;
}

export async function publishEditorialAnnotations(database,doc,language,expectedRevision,notes) {
  return database.transaction(async db=>{
    const key=[doc.id,language];
    await db.query(`INSERT INTO context_annotation_sets(id,document_id,language) VALUES($1,$2,$3)
      ON CONFLICT(document_id,language) DO NOTHING`,[randomUUID(),...key]);
    const head=await first(db,`SELECT id,current_revision FROM context_annotation_sets WHERE ${byDocument} FOR UPDATE`,key);
    if(head.current_revision!==expectedRevision)throw new LibraryError('annotation_revision_changed',409);
    const archived=Array.isArray(notes)&&notes.length===0&&head.current_revision!==null;
    if(!await lockDocument(db,doc,{archived}))throw new LibraryError('source_changed',409);
    const revision=await putRevision(db,head.id,doc,language,'editorial',notes);
    await db.query("UPDATE context_annotation_sets SET state='idle',generation_base=NULL WHERE id=$1 AND state<>'running'",[head.id]);
    return revision;
  });
}

export async function reportAnnotation(database,user,doc,language,revision,note,detail) {
  if(typeof revision!=='string'||!revisionFormat.test(revision)||typeof note!=='string'||!/^[a-f0-9]{64}$/u.test(note)||
    typeof detail!=='string'||!detail.trim()||detail.length>2000)throw new LibraryError('invalid_annotation_report',400);
  return database.transaction(async db=>{
    if(!await first(db,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[user]))
      throw new LibraryError('app_access_revoked',403);
    await new SongLibraryStore(db).assertDocumentAccess(user,doc);
    const matched=await first(db,`SELECT r.id FROM context_annotation_revisions r JOIN context_annotation_sets s ON s.id=r.set_id
      WHERE s.document_id=$1 AND s.language=$2 AND r.id=$3 AND r.content @> $4::jsonb`,
      [doc.id,language,revision,JSON.stringify([{id:note}])]);
    if(!matched)throw new LibraryError('invalid_annotation_report',400);
    const args=[user,revision,note,sha256(detail.trim())];
    const prior=await first(db,'SELECT id FROM context_annotation_reports WHERE user_id=$1 AND revision_id=$2 AND note_id=$3 AND detail_hash=$4',args);
    if(prior)return prior;
    const count=await first(db,"SELECT count(*) AS count FROM context_annotation_reports WHERE user_id=$1 AND created_at>now()-interval '1 day'",[user]);
    if(Number(count.count)>=20)throw new LibraryError('report_allowance_exhausted',429);
    return first(db,`INSERT INTO context_annotation_reports(user_id,revision_id,note_id,detail_hash,detail,id)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[...args,detail.trim(),randomUUID()]);
  });
}

const operationFor=(db,id)=>first(db,'SELECT state,context_annotation_stages FROM library_spend_operations WHERE id=$1 FOR UPDATE',[id]);
const checkpointProviderID=stages=>stages.connection_check?.responseID??stages.verification?.responseID??stages.draft?.responseID??null;
const interruptedState=(micros,attempts)=>micros===null?'unknown':attempts<3?'queued':'failed';
const finishJob=(db,id,state,attempts)=>db.query(`UPDATE context_annotation_sets SET state=$2,operation_id=NULL,
  eligible_at=clock_timestamp()+($3*interval '1 minute') WHERE id=$1`,[id,state,attempts*5]);

async function expire(tx,id=null) {
  // Same lock order as dispatch and settlement. Only incomplete stage billing
  // keeps a reservation. Every call must record its stage before dispatch.
  await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
  const stale=await tx.query(`SELECT id,operation_id,attempts,current_revision,generation_base FROM context_annotation_sets
    WHERE state='running' AND ${expired} AND ($1::uuid IS NULL OR id=$1) FOR UPDATE`,[id]);
  for(const row of stale.rows) {
    const operation=await operationFor(tx,row.operation_id);
    const stages=operation.context_annotation_stages;
    const costs=Object.values(stages).map(stage=>stage.estimatedMicros);
    const micros=costs.every(value=>Number.isSafeInteger(value)&&value>=0)?costs.reduce((sum,cost)=>sum+cost,0):null;
    const code=await settleSubmittedOperation(tx,row.operation_id,{actualMicros:micros,
      providerID:checkpointProviderID(stages),errorCode:'annotation_worker_expired'});
    const state=row.current_revision!==row.generation_base?'idle':code==='cost_reservation_exceeded'?'failed':interruptedState(micros,row.attempts);
    await finishJob(tx,row.id,state,row.attempts);
  }
  return stale.rows.length;
}

export function contextAnnotationService(store,{apiKey,generate=generateContextAnnotations,limits=annotationLimits(),selectionRevision,logger=console}={}) {
  const db=store.db;
  const enabled=Boolean(apiKey&&limits.enabled&&limits.daily&&limits.monthly);
  const current=(db,doc)=>new SongLibraryStore(db).isGenerationDocumentCurrent(doc,selectionRevision);
  const entry=(doc,language)=>first(db,`SELECT s.id,s.state,r.id AS revision,r.content,
      s.eligible_at<=now() AS due, s.started_at<=clock_timestamp()-${leaseWindow} AS expired
    FROM context_annotation_sets s LEFT JOIN context_annotation_revisions r ON r.id=s.current_revision
    WHERE s.document_id=$1 AND s.language=$2`,[doc.id,language]);

  function publicResult(row,knownRevision) {
    if(row?.revision)return row.revision===knownRevision
      ?{state:'unchanged',revisionID:row.revision}
      :{state:'ready',revisionID:row.revision,notes:row.content};
    return {state:!enabled||!row||row.state==='idle'||row.state==='obsolete'?'unavailable':row.state};
  }

  async function admit(doc,language,user) {
    if(!eligible(doc)||!await current(db,doc))return;
    return db.transaction(async tx=>{
      const settings=await first(tx,'SELECT enabled FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return;
      if(!await first(tx,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[user]))
        throw new LibraryError('app_access_revoked',403);
      const count=await first(tx,`SELECT count(*) AS n FROM context_annotation_sets WHERE queued_by=$1 AND created_at>=${utcDay}`,[user]);
      if(Number(count.n)>=5)return;
      const queued=await first(tx,"SELECT count(*) AS n FROM context_annotation_sets WHERE state='queued'");
      if(Number(queued.n)>=Math.min(500,limits.daily*2))return;
      await tx.query(`INSERT INTO context_annotation_sets(id,document_id,language,queued_by,state)
        VALUES($1,$2,$3,$4,'queued') ON CONFLICT(document_id,language) DO UPDATE
        SET state='queued',eligible_at=now() WHERE context_annotation_sets.state='obsolete'
        AND context_annotation_sets.current_revision IS NULL AND context_annotation_sets.attempts<3`,
        [randomUUID(),doc.id,language,user]);
    });
  }

  async function request(doc,language,user,knownRevision) {
    let row=await entry(doc,language);
    if(!row?.revision&&enabled&&(!row||row.state==='obsolete')) {
      await admit(doc,language,user);
      row=await entry(doc,language);
    }
    if(row?.state==='running'&&row.expired) {
      await db.transaction(tx=>expire(tx,row.id));
      row=await entry(doc,language);
    }
    return {result:publicResult(row,knownRevision),
      dispatch:enabled&&row?.state==='queued'&&row.due?row.id:null};
  }

  async function claim(id,doc) {
    return db.transaction(async tx=>{
      // Same row and admission trigger as all other paid Song Library work.
      const settings=await first(tx,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return null;
      const set=await lockSet(tx,id);
      if(set?.state!=='queued'||set.document_id!==doc.id||!set.due)return null;
      if(set.current_revision!==set.generation_base||!eligible(doc)||!await lockDocument(tx,doc)||!await current(tx,doc)) {
        await tx.query("UPDATE context_annotation_sets SET state='obsolete' WHERE id=$1",[id]);
        return null;
      }
      const counts=await first(tx,`SELECT
        count(*) FILTER(WHERE created_at>=${utcDay}) AS daily,count(*) AS monthly,
        (SELECT count(*) FROM context_annotation_sets WHERE state='running' AND NOT (${expired})) AS running
        FROM library_spend_operations WHERE kind='context_annotation' AND created_at>=${utcMonth}`);
      if(Number(counts.daily)>=limits.daily||Number(counts.monthly)>=limits.monthly||Number(counts.running)>=4)return null;
      try {checkBudget(settings,await budget(tx),reservedMicros);}
      catch(error) {if(error instanceof LibraryError&&error.status===429)return null;throw error;}
      const operation=randomUUID();
      await tx.query(`INSERT INTO library_spend_operations(id,operation_key,kind,context_annotation_id,state,reserved_micros,accounted_micros)
        VALUES($1,$2,'context_annotation',$3,'reserved',$4,$4)`,[operation,`context-annotation:${operation}`,id,reservedMicros]);
      await tx.query("UPDATE library_spend_operations SET state='submitted',submitted_at=clock_timestamp() WHERE id=$1",[operation]);
      await tx.query("UPDATE context_annotation_sets SET state='running',operation_id=$2,started_at=clock_timestamp(),attempts=attempts+1 WHERE id=$1",[id,operation]);
      return {operation,attempts:set.attempts+1,language:set.language};
    });
  }

  async function recordStage(operation,stage,data,{starting}) {
    const row=await db.transaction(async tx=>{
      await operationFor(tx,operation);
      return first(tx,`UPDATE library_spend_operations
      SET context_annotation_stages=jsonb_set(context_annotation_stages,ARRAY[$2]::text[],$3::jsonb)
      WHERE id=$1 AND (
        (state='submitted' AND (NOT $4 OR submitted_at>clock_timestamp()-${leaseWindow}))
        OR (state='unknown' AND NOT $4)
      ) RETURNING id`,[operation,stage,JSON.stringify(data),starting]);
    });
    if(!row&&starting)throw new LibraryError('annotation_claim_expired',409);
  }

  async function run(id,doc) {
    if(!enabled)return 'deferred';
    const job=await claim(id,doc);
    if(!job)return 'deferred';
    let candidate,error;
    try {
      candidate=await generate(doc,job.language,{apiKey,operationID:job.operation,
        onStage:(stage,data,options)=>recordStage(job.operation,stage,data,options)});
      validateAnnotationLanguage(validateAnnotation(doc,candidate.notes),job.language,doc);
    } catch(failure) {error=failure;}
    const micros=error?.micros??candidate?.micros;
    const charged=Number.isSafeInteger(micros)&&micros>=0?micros:null;
    const reason=error?.code??(error?'invalid_annotation_set':charged===null?'annotation_usage_unknown':null);
    return db.transaction(async tx=>{
      await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
      const set=await lockSet(tx,id);
      const matches=set.operation_id===job.operation;
      const operation=await operationFor(tx,job.operation);
      if(!matches&&(operation?.state!=='unknown'||charged===null))return 'unknown';
      const stages=operation.context_annotation_stages;
      const code=await settleSubmittedOperation(tx,job.operation,{actualMicros:charged,
        providerID:checkpointProviderID(stages),errorCode:reason});
      // A late response can settle billing, including before the sweeper runs.
      if(!matches)return 'unknown';
      let state='idle',outcome='ready';
      if(charged===null||code) {
        state=code==='provider_configuration_changed'||code==='cost_reservation_exceeded'?'failed'
          :charged===null?'unknown':error?.retryable&&job.attempts<3?'queued':'failed';
        outcome=state;
        logger.error('context_annotation_generation_failed',{code});
      } else if(set.current_revision!==set.generation_base) {
        // An editorial revision replaced the generation baseline.
      } else if(await lockDocument(tx,doc)&&await current(tx,doc)) {
        const revision=await putRevision(tx,id,doc,job.language,'automatic',candidate.notes,candidate.audit);
        if(!revision)state=outcome=interruptedState(charged,job.attempts);
      } else {state='obsolete';outcome=state;}
      // Editorial publication ends generation even if its operation retains a hold.
      if(set.current_revision!==set.generation_base)state='idle';
      await finishJob(tx,id,state,job.attempts);
      return outcome;
    });
  }

  async function drain() {
    const expiredCount=await db.transaction(tx=>expire(tx));
    const summary={expired:expiredCount,examined:0,storageErrors:0,ready:0,failed:0,obsolete:0,queued:0,deferred:0,unknown:0};
    if(!enabled)return summary;
    // A wave takes up to 210s in provider time. Reserve time for DB work and alerts.
    const deadline=Date.now()+60_000;
    const examined=[];
    while(summary.examined<12&&Date.now()<deadline) {
      const pending=await db.query(`SELECT id,document_id FROM context_annotation_sets
        WHERE state='queued' AND eligible_at<=now() AND id<>ALL($1::uuid[])
        ORDER BY eligible_at,created_at LIMIT 4`,[examined]);
      if(!pending.rows.length)break;
      examined.push(...pending.rows.map(row=>row.id));
      const outcomes=await Promise.allSettled(pending.rows.map(async row=>{
        const doc=await store.document(row.document_id);
        if(doc)return run(row.id,doc);
        await db.query("UPDATE context_annotation_sets SET state='obsolete' WHERE id=$1 AND state='queued'",[row.id]);
        return 'obsolete';
      }));
      summary.examined+=outcomes.length;
      for(const outcome of outcomes) {
        if(outcome.status==='fulfilled')summary[outcome.value]++;
        else summary.storageErrors++;
      }
      if(outcomes.every(outcome=>outcome.status==='fulfilled'&&outcome.value==='deferred'))break;
    }
    return summary;
  }

  return {enabled,request,run,drain};
}

export async function requeueAnnotation(database,doc,language,selectionRevision,expectedRevision) {
  if(!eligible(doc)||!await new SongLibraryStore(database).isGenerationDocumentCurrent(doc,selectionRevision))
    throw new LibraryError('source_changed',409);
  const row=await first(database,`UPDATE context_annotation_sets s
    SET state='queued',generation_base=s.current_revision,eligible_at=now(),attempts=0
    WHERE s.document_id=$1 AND s.language=$2 AND
      ((s.current_revision IS NULL AND $3::uuid IS NULL AND s.state IN ('failed','unknown','obsolete')) OR
      (s.state IN ('idle','failed','unknown','obsolete') AND s.current_revision=$3 AND EXISTS
      (SELECT 1 FROM context_annotation_revisions r WHERE r.id=s.current_revision AND r.origin='automatic')))
      AND NOT EXISTS (SELECT 1 FROM library_spend_operations o WHERE o.context_annotation_id=s.id AND o.state='unknown')
    RETURNING state`,[doc.id,language,expectedRevision??null]);
  if(!row)throw new LibraryError('annotation_not_retryable',409);
  return row;
}

export async function settleUnknownAnnotationSpend(database,id,actualMicros) {
  if(typeof id!=='string'||!revisionFormat.test(id)||!Number.isSafeInteger(actualMicros)||actualMicros<0)
    throw new LibraryError('invalid_usage',400);
  return database.transaction(async tx=>{
    await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
    const row=await first(tx,`SELECT provider_id FROM library_spend_operations
      WHERE id=$1 AND kind='context_annotation' AND state='unknown' FOR UPDATE`,[id]);
    if(!row)throw new LibraryError('annotation_spend_not_unknown',409);
    const code=await settleSubmittedOperation(tx,id,{actualMicros,providerID:row.provider_id,errorCode:'annotation_usage_reconciled'});
    return {id,actualMicros,code};
  });
}
