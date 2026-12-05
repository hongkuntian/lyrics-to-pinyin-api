import {createHash,randomUUID} from 'node:crypto';
import {LibraryError,SongLibraryStore} from './store.js';
import {ANNOTATION_RECIPE,generateContextAnnotations,validateAnnotation} from './context-annotation-model.js';

const first=async(db,sql,args=[]) => (await db.query(sql,args)).rows[0];
const identity=(doc,language)=>[doc.id,doc.sourceHash,language];
const nowUTC="(now() AT TIME ZONE 'UTC')";
const noteID=anchors=>createHash('sha256').update(JSON.stringify(anchors.map(a=>[a.sourceID,a.lower,a.upper]).sort())).digest('hex');
const docMatch='document_id=$1 AND source_hash=$2 AND language=$3';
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
    if(!await first(db,'SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2 AND superseded_by IS NULL FOR SHARE',key.slice(0,2)))
      throw new LibraryError('source_changed',409);
    return putRevision(db,doc,language,'editorial',notes);
  });
}

export async function reportAnnotation(database,user,doc,language,revision,note,detail) {
  if(typeof revision!=='string'||!revisionFormat.test(revision)||typeof note!=='string'||!/^[a-f0-9]{64}$/u.test(note)||
    typeof detail!=='string'||!detail.trim()||detail.length>2000)throw new LibraryError('invalid_annotation_report',400);
  return database.transaction(async db=>{
    await db.query('SELECT id FROM library_users WHERE id=$1 FOR UPDATE',[user]);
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

  async function claim(key) {
    return db.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(71309,44)');
      await tx.query(`UPDATE context_annotation_jobs SET state='unknown',finished_at=now()
        WHERE state='running' AND started_at<now()-interval '6 minutes'`);
      const counts=await first(tx,`SELECT
        count(*) FILTER(WHERE started_at>=date_trunc('day',${nowUTC}) AT TIME ZONE 'UTC') AS daily,
        count(*) FILTER(WHERE started_at>=date_trunc('month',${nowUTC}) AT TIME ZONE 'UTC') AS monthly,
        (SELECT count(*) FROM context_annotation_jobs WHERE state='running') AS running FROM context_annotation_attempts`);
      const settings=await first(tx,'SELECT enabled FROM library_settings WHERE id=1 FOR SHARE');
      if(!settings?.enabled||Number(counts.daily)>=limits.daily||Number(counts.monthly)>=limits.monthly||Number(counts.running)>=4)return null;
      const job=await first(tx,`UPDATE context_annotation_jobs SET state='running',started_at=now(),attempts=attempts+1
        WHERE ${docMatch} AND state='queued' AND eligible_at<=now() RETURNING selection_revision,recipe,attempts`,key);
      if(job)await tx.query('INSERT INTO context_annotation_attempts(document_id,source_hash,language,id) VALUES($1,$2,$3,$4)',[...key,randomUUID()]);
      return job;
    });
  }

  async function run(doc,language) {
    if(!active)return;
    const key=identity(doc,language);
    const job=await claim(key);
    if(!job)return;
    const finish=async(state,audit=null)=>db.query(`UPDATE context_annotation_jobs SET state=$4,finished_at=now(),audit=$5
      WHERE ${docMatch} AND state='running'`,[...key,state,audit&&JSON.stringify(audit)]);
    try {
      if(!eligible(doc)||job.recipe!==ANNOTATION_RECIPE||job.selection_revision!==selectionRevision||
        !await store.isGenerationDocumentCurrent(doc,selectionRevision))return await finish('obsolete');
      if((await read(doc,language)).state==='ready')return await finish('ready');
      const result=await generate(doc,language,{apiKey});
      await db.transaction(async tx=>{
        const head=await lockSet(tx,key);
        if(!await first(tx,`SELECT 1 FROM context_annotation_jobs WHERE ${docMatch} AND state='running' FOR UPDATE`,key))return;
        const valid=await first(tx,'SELECT id FROM lyric_documents WHERE id=$1 AND source_hash=$2 AND superseded_by IS NULL FOR SHARE',key.slice(0,2));
        const current=valid&&await new SongLibraryStore(tx).isGenerationDocumentCurrent(doc,selectionRevision);
        if(current&&!head.current_revision)await putRevision(tx,doc,language,'automatic',result.notes);
        await tx.query(`UPDATE context_annotation_jobs SET state=$4,finished_at=now(),audit=$5 WHERE ${docMatch}`,
          [...key,current?'ready':'obsolete',JSON.stringify(result.audit)]);
      });
    } catch(error) {
      if(error?.retryable&&job.attempts<3) {
        await db.query(`UPDATE context_annotation_jobs SET state='queued',eligible_at=now()+($4*interval '1 minute')
          WHERE ${docMatch} AND state='running'`,[...key,job.attempts*5]);
        return;
      }
      logger.error('context_annotation_generation_failed');
      await finish('failed');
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
    if(!active)return 0;
    const pending=await db.query(`SELECT document_id,source_hash,language FROM context_annotation_jobs
      WHERE state='queued' AND eligible_at<=now() ORDER BY created_at LIMIT 12`);
    await Promise.all(pending.rows.map(async row=>{
      const doc=await store.document(row.document_id);
      if(doc?.sourceHash===row.source_hash)return run(doc,row.language);
      await db.query(`UPDATE context_annotation_jobs SET state='obsolete',finished_at=now()
        WHERE ${docMatch} AND state='queued'`,[row.document_id,row.source_hash,row.language]);
    }));
    return pending.rows.length;
  }

  return {read,ensure,drain};
}
