import {createHash,randomUUID} from 'node:crypto';
import {budget,checkBudget} from './spending.js';
import {LibraryError,SongLibraryStore} from './store.js';
import {ANNOTATION_RECIPE,generateContextAnnotations,validateAnnotation,validateAnnotationLanguage} from './context-annotation-model.js';

const first=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0];
const identity=(doc,language)=>[doc.id,doc.sourceHash,language];
const nowUTC="(now() AT TIME ZONE 'UTC')";
const noteID=anchors=>createHash('sha256').update(JSON.stringify(anchors.map(a=>[a.sourceID,a.lower,a.upper]).sort())).digest('hex');
const docMatch='document_id=$1 AND source_hash=$2 AND language=$3';
// Bound both model stages plus three web searches and conservatively priced retrieved tokens.
const reservedMicros=150_000;
const expireSQL=`UPDATE context_annotation_jobs SET state='unknown',finished_at=now()
  WHERE state='running' AND started_at<now()-interval '6 minutes'`;
const revisionFormat=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const validLimit=(value,fallback)=>typeof value==='string'&&/^\d{1,6}$/u.test(value)?Number(value):fallback;

export function annotationLimits(env=process.env) {
  return {enabled:env.LYRICA_CONTEXT_ANNOTATIONS_ENABLED!=='0',
    daily:validLimit(env.LYRICA_CONTEXT_ANNOTATIONS_DAILY,100),
    monthly:validLimit(env.LYRICA_CONTEXT_ANNOTATIONS_MONTHLY,2000)};
}

function eligible(doc) {
  const {quality,song}=doc.response;
  return !quality.partial&&!quality.instrumental&&Boolean(song.language)&&
    doc.structure.occurrences.length>0&&doc.structure.occurrences.length<=350&&
    doc.structure.occurrences.reduce((size,row)=>size+Buffer.byteLength(row.lyricText),0)<=32_000;
}

async function lockSet(db,key) {
  await db.query('INSERT INTO context_annotation_sets(document_id,source_hash,language) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',key);
  return first(db,`SELECT current_revision FROM context_annotation_sets WHERE ${docMatch} FOR UPDATE`,key);
}

async function putRevision(db,doc,language,origin,rawNotes) {
  const notes=validateAnnotation(doc,rawNotes).map(note=>({id:noteID(note.anchors),...note}));
  validateAnnotationLanguage(notes,language);
  const key=identity(doc,language),id=randomUUID();
  await db.query(`INSERT INTO context_annotation_revisions(document_id,source_hash,language,id,origin,content)
    VALUES($1,$2,$3,$4,$5,$6)`,[...key,id,origin,JSON.stringify(notes)]);
  await db.query(`UPDATE context_annotation_sets SET current_revision=$4 WHERE ${docMatch}`,[...key,id]);
  return id;
}

export async function publishEditorialAnnotations(database,doc,language,expectedRevision,notes) {
  return database.transaction(async db=>{
    const key=identity(doc,language),head=await lockSet(db,key);
    if(head.current_revision!==expectedRevision)throw new LibraryError('annotation_revision_changed',409);
    if(!await first(db,'SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2 AND ($3 OR superseded_by IS NULL) FOR SHARE',[...key.slice(0,2),Array.isArray(notes)&&notes.length===0&&head.current_revision!==null]))
      throw new LibraryError('source_changed',409);
    return putRevision(db,doc,language,'editorial',notes);
  });
}

export async function reportAnnotation(database,user,doc,language,revision,note,detail) {
  if(typeof revision!=='string'||!revisionFormat.test(revision)||typeof note!=='string'||!/^[a-f0-9]{64}$/u.test(note)||
    typeof detail!=='string'||!detail.trim()||detail.length>2000)throw new LibraryError('invalid_annotation_report',400);
  return database.transaction(async db=>{
    if(!await first(db,'SELECT id FROM library_users WHERE id=$1 AND NOT disabled FOR UPDATE',[user]))
      throw new LibraryError('app_access_revoked',403);
    await new SongLibraryStore(db).assertDocumentAccess(user,doc);
    const matched=await first(db,`SELECT id FROM context_annotation_revisions WHERE ${docMatch} AND id=$4
      AND content @> $5::jsonb`,[...identity(doc,language),revision,JSON.stringify([{id:note}])]);
    if(!matched)throw new LibraryError('invalid_annotation_report',400);
    const args=[user,revision,note,detail.trim()];
    const prior=await first(db,'SELECT id FROM context_annotation_reports WHERE user_id=$1 AND revision_id=$2 AND note_id=$3 AND detail=$4',args);
    if(prior)return prior;
    const count=await first(db,"SELECT count(*) AS count FROM context_annotation_reports WHERE user_id=$1 AND created_at>now()-interval '1 day'",[user]);
    if(Number(count.count)>=20)throw new LibraryError('report_allowance_exhausted',429);
    return first(db,'INSERT INTO context_annotation_reports(user_id,revision_id,note_id,detail,id) VALUES($1,$2,$3,$4,$5) RETURNING id',[...args,randomUUID()]);
  });
}

export function contextAnnotationService(store,{apiKey,generate=generateContextAnnotations,limits=annotationLimits(),selectionRevision,logger=console}={}) {
  const db=store.db;
  const active=Boolean(apiKey&&limits.enabled&&limits.daily&&limits.monthly);
  const read=async(doc,language,knownRevision)=>{
    const key=identity(doc,language);
    const row=await first(db,`SELECT r.id,r.content FROM context_annotation_sets s
      JOIN context_annotation_revisions r ON r.id=s.current_revision
      WHERE s.document_id=$1 AND s.source_hash=$2 AND s.language=$3`,key);
    if(row)return row.id===knownRevision?{state:'unchanged',revisionID:row.id}:{state:'ready',revisionID:row.id,notes:row.content};
    const job=await first(db,`SELECT state FROM context_annotation_jobs WHERE ${docMatch}`,key);
    return {state:job?.state??'missing'};
  };

  async function claim(doc,language,key) {
    return db.transaction(async tx=>{
      // All paid library work serializes its reservation on this row.
      const settings=await first(tx,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return null;
      await tx.query(expireSQL);
      const head=await lockSet(tx,key);
      const job=await first(tx,`SELECT selection_revision,recipe,attempts FROM context_annotation_jobs
        WHERE ${docMatch} AND state='queued' AND eligible_at<=now() FOR UPDATE`,key);
      if(!job)return null;
      const valid=await first(tx,'SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2 AND superseded_by IS NULL FOR SHARE',key.slice(0,2));
      const state=head.current_revision?'ready':!valid||job.recipe!==ANNOTATION_RECIPE||job.selection_revision!==selectionRevision||
        !await new SongLibraryStore(tx).isGenerationDocumentCurrent(doc,selectionRevision)?'obsolete':null;
      if(state) {
        await tx.query(`UPDATE context_annotation_jobs SET state=$4,finished_at=now() WHERE ${docMatch}`,[...key,state]);
        return null;
      }
      const counts=await first(tx,`SELECT
        count(*) FILTER(WHERE started_at>=date_trunc('day',${nowUTC}) AT TIME ZONE 'UTC') AS daily,
        count(*) FILTER(WHERE started_at>=date_trunc('month',${nowUTC}) AT TIME ZONE 'UTC') AS monthly,
        (SELECT count(*) FROM context_annotation_jobs WHERE state='running') AS running FROM context_annotation_attempts`);
      if(Number(counts.daily)>=limits.daily||Number(counts.monthly)>=limits.monthly||Number(counts.running)>=4)return null;
      try {checkBudget(settings,await budget(tx),reservedMicros);}
      catch(error) {if(error instanceof LibraryError&&error.status===429)return null;throw error;}
      await tx.query(`UPDATE context_annotation_jobs SET state='running',started_at=now(),attempts=attempts+1
        WHERE ${docMatch}`,key);
      const attemptID=randomUUID();
      await tx.query('INSERT INTO context_annotation_attempts(document_id,source_hash,language,id,accounted_micros) VALUES($1,$2,$3,$4,$5)',[...key,attemptID,reservedMicros]);
      return {attemptID,attempts:job.attempts+1};
    });
  }

  async function run(doc,language) {
    if(!active)return 'deferred';
    const key=identity(doc,language);
    const job=await claim(doc,language,key);
    if(!job)return 'deferred';
    try {
      const result=await generate(doc,language,{apiKey});
      return await db.transaction(async tx=>{
        await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
        const head=await lockSet(tx,key);
        if(!await first(tx,`SELECT 1 FROM context_annotation_jobs WHERE ${docMatch} AND state='running' FOR UPDATE`,key))return 'unknown';
        const charged=Number.isSafeInteger(result.micros)&&result.micros>=0?result.micros:null;
        if(charged!==null)await tx.query('UPDATE context_annotation_attempts SET accounted_micros=$2,settled_at=now() WHERE id=$1',[job.attemptID,charged]);
        if(charged!==null&&charged>reservedMicros) {
          await tx.query('UPDATE library_settings SET enabled=false,review_enabled=false WHERE id=1');
          await tx.query(`UPDATE context_annotation_jobs SET state='failed',finished_at=now(),audit=$4 WHERE ${docMatch}`,
            [...key,JSON.stringify({reason:'cost_reservation_exceeded'})]);
          return 'failed';
        }
        const valid=await first(tx,'SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2 AND superseded_by IS NULL FOR SHARE',key.slice(0,2));
        const current=valid&&await new SongLibraryStore(tx).isGenerationDocumentCurrent(doc,selectionRevision);
        if(current&&!head.current_revision)await putRevision(tx,doc,language,'automatic',result.notes);
        const state=current?'ready':'obsolete';
        await tx.query(`UPDATE context_annotation_jobs SET state=$4,finished_at=now(),audit=$5 WHERE ${docMatch}`,
          [...key,state,JSON.stringify(result.audit??null)]);
        return state;
      });
    } catch(error) {
      if(error?.retryable&&job.attempts<3) {
        await db.query(`UPDATE context_annotation_jobs SET state='queued',eligible_at=now()+($4*interval '1 minute')
          WHERE ${docMatch} AND state='running'`,[...key,job.attempts*5]);
        return 'queued';
      }
      logger.error('context_annotation_generation_failed');
      await db.query(`UPDATE context_annotation_jobs SET state='failed',finished_at=now() WHERE ${docMatch} AND state='running'`,key);
      return 'failed';
    }
  }

  async function ensure(doc,language) {
    if(!active||!eligible(doc))return;
    const key=identity(doc,language);
    const existing=await read(doc,language);
    if(existing.state==='queued')return run(doc,language);
    if(existing.state!=='missing'||!await store.isGenerationDocumentCurrent(doc,selectionRevision))return;
    await db.transaction(async tx=>{
      const head=await lockSet(tx,key);
      if(head.current_revision)return;
      await tx.query(`INSERT INTO context_annotation_jobs(document_id,source_hash,language,selection_revision,recipe)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[...key,selectionRevision,ANNOTATION_RECIPE]);
    });
    return run(doc,language);
  }

  async function drain() {
    const expiry=await db.query(expireSQL);
    const summary={expired:expiry.rowCount??0,examined:0,ready:0,failed:0,obsolete:0,queued:0,deferred:0,unknown:0};
    if(!active)return summary;
    const deadline=Date.now()+120_000;
    while(summary.examined<12&&Date.now()<deadline) {
      const pending=await db.query(`SELECT document_id,source_hash,language FROM context_annotation_jobs
        WHERE state='queued' AND eligible_at<=now() ORDER BY created_at LIMIT 4`);
      if(!pending.rows.length)break;
      const outcomes=await Promise.all(pending.rows.map(async row=>{
        const doc=await store.document(row.document_id);
        if(doc?.sourceHash===row.source_hash&&eligible(doc))return run(doc,row.language);
        await db.query(`UPDATE context_annotation_jobs SET state='obsolete',finished_at=now()
          WHERE ${docMatch} AND state='queued'`,[row.document_id,row.source_hash,row.language]);
        return 'obsolete';
      }));
      summary.examined+=outcomes.length;
      for(const outcome of outcomes)summary[outcome]++;
      if(outcomes.every(outcome=>outcome==='deferred'))break;
    }
    return summary;
  }

  return {read,ensure,drain};
}

export async function requeueAnnotation(database,doc,language,selectionRevision) {
  const key=identity(doc,language);
  if(!eligible(doc)||!await new SongLibraryStore(database).isGenerationDocumentCurrent(doc,selectionRevision))
    throw new LibraryError('source_changed',409);
  const row=await first(database,`UPDATE context_annotation_jobs SET state='queued',eligible_at=now(),finished_at=NULL,
    attempts=0,selection_revision=$4,recipe=$5 WHERE ${docMatch} AND state IN ('failed','obsolete') RETURNING state`,[...key,selectionRevision,ANNOTATION_RECIPE]);
  if(!row)throw new LibraryError('annotation_not_retryable',409);
  return row;
}
