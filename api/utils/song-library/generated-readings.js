import {randomUUID} from 'node:crypto';
import {arabicAnnotation,generateArabicReadings,readingEligible,readingRequests} from '../arabic-readings.js';
import {pronunciationKey} from '../pronunciation-aids.js';
import {budget,checkBudget,settleSubmittedOperation} from './spending.js';
import {LibraryError,SongLibraryStore} from './store.js';
import {reservationMicros} from './translation.js';

// A generated pronunciation profile is written by a model once per lyric source and shared by every
// reader through pronunciation_aids. The first request queues one job and dispatches it after the
// response; later requests poll. Jobs record no reader: daily and monthly job caps, the running cap
// and the Song Library budget bound the spend. A reading never holds more than half the day's emergency
// budget, and only one runs at a time, so translations and Study keep room while a song is read.
// Spend the provider may have charged but did not report (a timeout, a worker that died) parks the job
// as unknown until an operator settles it (scripts/song-library-admin.js settle-pronunciation-spend).
const first=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0]??null;
const utcDay="(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
const utcMonth="(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
// Longer than the function's 300 s limit, so a lease expires only once its worker is gone.
const leaseWindow="interval '6 minutes'";
const expired=`started_at<=clock_timestamp()-${leaseWindow}`;
const final=new Set(['provider_refused','provider_configuration_changed','cost_reservation_exceeded','source_too_large','invalid_pronunciation_source']);
const validLimit=(value,fallback)=>typeof value==='string'&&/^\d{1,6}$/u.test(value)?Number(value):fallback;

export function readingLimits(env=process.env) {
  return {daily:validLimit(env.LYRICA_GENERATED_READINGS_DAILY,20),monthly:validLimit(env.LYRICA_GENERATED_READINGS_MONTHLY,200),running:1};
}

const generators={'ar-latin':{eligible:readingEligible,bodies:doc=>readingRequests(doc),generate:generateArabicReadings,annotate:arabicAnnotation}};

/** Park expired leases (one job's, or every job's) on their unknown spend. Lock order: settings, jobs, operation. */
async function expire(tx,key=null) {
  await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
  const stale=await tx.query(`SELECT id,operation_id FROM pronunciation_jobs
    WHERE state='running' AND ${expired} AND ($1::text IS NULL OR id=$1) FOR UPDATE`,[key]);
  for(const row of stale.rows) {
    // The provider may still have charged: the reservation stays held as unknown spend.
    await settleSubmittedOperation(tx,row.operation_id,{actualMicros:null,errorCode:'reading_worker_expired'});
    await tx.query(`UPDATE pronunciation_jobs SET state='unknown',operation_id=NULL,error_code='reading_worker_expired'
      WHERE id=$1`,[row.id]);
  }
  return stale.rows.length;
}

export function generatedReadingService(store,{apiKey,limits=readingLimits(),selectionRevision,generate,logger=console}={}) {
  const db=store.db;
  const enabled=Boolean(apiKey&&limits.daily&&limits.monthly);
  const current=(tx,doc)=>new SongLibraryStore(tx).isGenerationDocumentCurrent(doc,selectionRevision);
  const job=key=>first(db,`SELECT state,eligible_at<=now() AS due,${expired} AS expired FROM pronunciation_jobs WHERE id=$1`,[key]);
  const aid=(tx,key)=>first(tx,'SELECT annotation FROM pronunciation_aids WHERE id=$1',[key]);
  // The database switch (song-library-admin disable) stops new readings; saved ones stay readable.
  const live=async()=>enabled&&Boolean((await first(db,'SELECT enabled FROM library_settings WHERE id=1'))?.enabled);
  const generatorFor=profile=>{
    const generator=generators[profile.id];
    if(!generator)throw new LibraryError('unsupported_pronunciation_profile',422);
    return generator;
  };

  async function admit(doc,profile,key) {
    if(!generatorFor(profile).eligible(doc)||!await current(db,doc))return;
    await db.transaction(async tx=>{
      // Same row and order as all other paid Song Library admission.
      const settings=await first(tx,'SELECT enabled FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return;
      const counts=await first(tx,`SELECT count(*) FILTER(WHERE created_at>=${utcDay}) AS daily,count(*) AS monthly
        FROM pronunciation_jobs WHERE created_at>=${utcMonth}`);
      if(Number(counts.daily)>=limits.daily||Number(counts.monthly)>=limits.monthly)return;
      await tx.query(`INSERT INTO pronunciation_jobs(id,document_id,source_hash,profile_id,engine_version)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,[key,doc.id,doc.sourceHash,profile.id,profile.engineVersion]);
    });
  }

  /** The reader's view: ready with the annotation, running while a job is queued or working, otherwise unavailable. */
  async function request(doc,profile) {
    const key=pronunciationKey(doc,profile.id);
    const ready=await aid(db,key);
    if(ready)return {result:{state:'ready',pronunciation:ready.annotation},dispatch:null};
    const on=await live();
    let row=await job(key);
    if(!row&&on) {await admit(doc,profile,key);row=await job(key);}
    if(row?.state==='running'&&row.expired) {await db.transaction(tx=>expire(tx,key));row=await job(key);}
    if(row?.state==='ready') {
      const saved=await aid(db,key);
      if(saved)return {result:{state:'ready',pronunciation:saved.annotation},dispatch:null};
    }
    const working=on&&(row?.state==='running'||row?.state==='queued'&&row.due);
    return {result:{state:working?'running':'unavailable'},dispatch:working&&row.state==='queued'?key:null};
  }

  async function claim(key,doc,profile) {
    return db.transaction(async tx=>{
      const settings=await first(tx,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return null;
      // Any song's stale lease, so a dead worker's hold is parked even if no one asks for that song again.
      await expire(tx);
      const row=await first(tx,'SELECT *,eligible_at<=now() AS due FROM pronunciation_jobs WHERE id=$1 FOR UPDATE',[key]);
      if(row?.state!=='queued'||!row.due||row.document_id!==doc.id||row.source_hash!==doc.sourceHash)return null;
      const generator=generatorFor(profile);
      if(row.engine_version!==profile.engineVersion||!generator.eligible(doc)||!await current(tx,doc)) {
        await tx.query("UPDATE pronunciation_jobs SET state='obsolete' WHERE id=$1",[key]);
        return null;
      }
      const running=await first(tx,`SELECT count(*) AS n FROM pronunciation_jobs WHERE state='running' AND NOT (${expired})`);
      if(Number(running.n)>=limits.running)return null;
      let bodies,reserved;
      try {
        bodies=generator.bodies(doc);reserved=bodies.reduce((sum,body)=>sum+reservationMicros(body),0);
        // A reservation no empty day could admit, or one that could hold half the emergency day, never runs.
        if(reserved*2>Number(settings.emergency_daily_micros)||reserved>Number(settings.emergency_monthly_micros)
          ||reserved>Number(settings.daily_micros)||reserved>Number(settings.monthly_micros))
          throw new LibraryError('reading_reservation_too_large',422);
        // Together with readings still held (running, or parked on unknown spend), at most half the emergency day.
        const held=await first(tx,`SELECT coalesce(sum(accounted_micros),0) AS micros FROM library_spend_operations
          WHERE kind='pronunciation' AND state IN ('reserved','submitted','unknown')`);
        if((Number(held.micros)+reserved)*2>Number(settings.emergency_daily_micros))throw new LibraryError('reading_holds_exhausted',429);
        checkBudget(settings,await budget(tx),reserved);
      } catch(error) {
        if(!(error instanceof LibraryError))throw error;
        // A full budget: try again after an hour; until then readers see no reading line.
        if(error.status===429)await tx.query("UPDATE pronunciation_jobs SET eligible_at=clock_timestamp()+interval '1 hour',error_code=$2 WHERE id=$1",[key,error.code]);
        // A song that can never be admitted fails; an operator may retry it after raising the budget.
        else await tx.query("UPDATE pronunciation_jobs SET state='failed',error_code=$2 WHERE id=$1",[key,error.code]);
        return null;
      }
      const operation=randomUUID();
      await tx.query(`INSERT INTO library_spend_operations(id,operation_key,kind,pronunciation_job_id,state,reserved_micros,accounted_micros)
        VALUES($1,$2,'pronunciation',$3,'reserved',$4,$4)`,[operation,`pronunciation:${operation}`,key,reserved]);
      // Each part's request id is recorded before anything is sent, so even a worker that dies leaves
      // ids the provider can look up.
      const clientRequestIDs=bodies.map((_,index)=>`lyrica-reading-${operation}-p${index+1}`);
      const parts=clientRequestIDs.map((clientRequestID,index)=>({part:index+1,clientRequestID,responseID:null,micros:null,code:null}));
      await tx.query("UPDATE library_spend_operations SET state='submitted',submitted_at=clock_timestamp(),pronunciation_parts=$2 WHERE id=$1",
        [operation,JSON.stringify(parts)]);
      await tx.query(`UPDATE pronunciation_jobs SET state='running',operation_id=$2,started_at=clock_timestamp(),
        attempts=attempts+1,error_code=NULL WHERE id=$1`,[key,operation]);
      return {operation,attempts:row.attempts+1,bodies,clientRequestIDs};
    });
  }

  /** Generate, settle the spend and store the shared annotation. Returns the job's next state. */
  async function run(key,doc,profile) {
    if(!enabled)return 'deferred';
    const claimed=await claim(key,doc,profile);
    if(!claimed)return 'deferred';
    const generator=generatorFor(profile);
    let result,error;
    try {result=await (generate??generator.generate)(doc,{apiKey,bodies:claimed.bodies,clientRequestIDs:claimed.clientRequestIDs});}
    catch(failure) {error=failure;}
    const micros=error?error.actualMicros:result.actualMicros;
    const charged=Number.isSafeInteger(micros)&&micros>=0?micros:null;
    const reason=error?(error.code??'reading_generation_failed'):charged===null?'reading_usage_unknown':null;
    const providerID=(error?.providerResponse??result?.response)?.id;
    const parts=error?.parts??result?.parts;
    const store=async tx=>{
      const annotation=generator.annotate(doc,profile,key,result.content);
      await tx.query(`INSERT INTO pronunciation_aids(id,document_id,source_hash,profile_id,profile_version,engine_version,annotation)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
        [key,doc.id,doc.sourceHash,profile.id,profile.version,profile.engineVersion,JSON.stringify(annotation)]);
    };
    return db.transaction(async tx=>{
      await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
      const row=await first(tx,'SELECT operation_id,state,attempts FROM pronunciation_jobs WHERE id=$1 FOR UPDATE',[key]);
      const matches=row?.operation_id===claimed.operation;
      const operation=await first(tx,'SELECT state FROM library_spend_operations WHERE id=$1 FOR UPDATE',[claimed.operation]);
      const evidence=()=>parts?tx.query('UPDATE library_spend_operations SET pronunciation_parts=$2 WHERE id=$1',[claimed.operation,JSON.stringify(parts)]):null;
      // A changed configuration switches paid work off whenever it arrives, even with its spend unknown.
      if(!matches&&reason==='provider_configuration_changed')await tx.query('UPDATE library_settings SET enabled=false,review_enabled=false WHERE id=1');
      // A late reply after its lease expired settles only its own spend; one without usage keeps its evidence.
      if(!matches&&(operation?.state!=='unknown'||charged===null)) {
        if(operation?.state==='unknown')await evidence();
        return 'unknown';
      }
      await evidence();
      const code=await settleSubmittedOperation(tx,claimed.operation,{actualMicros:charged,
        providerID:typeof providerID==='string'&&providerID.length<=200?providerID:null,errorCode:reason});
      if(!matches) {
        // The job parked on this spend may go on: with this reply if it read the song, else by retrying.
        const held=await first(tx,"SELECT 1 FROM library_spend_operations WHERE pronunciation_job_id=$1 AND state='unknown'",[key]);
        if(row?.state!=='unknown'||held)return 'unknown';
        const usable=!error&&!code&&await current(tx,doc);
        if(usable)await store(tx);
        const next=usable?'ready':final.has(code??reason)||row.attempts>=3?'failed':'queued';
        await tx.query('UPDATE pronunciation_jobs SET state=$2,error_code=$3,eligible_at=clock_timestamp() WHERE id=$1',
          [key,next,next==='ready'?null:code??reason]);
        return next;
      }
      let state='ready';
      if(error||code||charged===null) {
        // Spend the provider may have charged but did not report keeps its reservation and parks the job.
        state=charged===null?'unknown':final.has(code??reason)||claimed.attempts>=3?'failed':'queued';
        logger.error('generated_reading_failed',{profile:profile.id,code:code??reason,detail:error?.detail});
      } else if(await current(tx,doc))await store(tx);
      else state='obsolete';
      // A first failure retries at once while the reader is still waiting; later ones back off.
      await tx.query(`UPDATE pronunciation_jobs SET state=$2,operation_id=NULL,error_code=$3,
        eligible_at=clock_timestamp()+($4*interval '1 minute') WHERE id=$1`,
        [key,state,state==='ready'?null:code??reason,claimed.attempts<=1?0:claimed.attempts*5]);
      return state;
    });
  }

  return {enabled,request,run};
}

// Operator reconciliation, mirroring the context-annotation commands: list jobs and holds, settle a
// hold from the provider's usage records, and retry a failed or reconciled job.
/** Parks every expired lease first, so a dead worker's hold is listed as unknown and can be settled. */
export async function readingJobs(database) {
  await database.transaction(tx=>expire(tx));
  return (await database.query(`SELECT j.id,j.document_id,j.source_hash,j.profile_id,j.engine_version,j.state,j.attempts,j.error_code,
      j.created_at,j.eligible_at,o.id AS operation_id,o.state AS spend_state,o.submitted_at,o.reserved_micros,o.accounted_micros,o.provider_id,
      o.error_code AS spend_error,o.pronunciation_parts
    FROM pronunciation_jobs j LEFT JOIN LATERAL (SELECT * FROM library_spend_operations WHERE pronunciation_job_id=j.id
      ORDER BY (state='unknown') DESC,created_at DESC LIMIT 1) o ON true
    WHERE j.state<>'ready' OR o.state='unknown' ORDER BY (o.state='unknown') DESC NULLS LAST,j.created_at DESC LIMIT 100`)).rows;
}
export async function settleUnknownReadingSpend(database,id,actualMicros) {
  if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(id)||!Number.isSafeInteger(actualMicros)||actualMicros<0)
    throw new LibraryError('invalid_usage',400);
  return database.transaction(async tx=>{
    await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
    // A hold whose worker's lease expired is parked first, with nobody polling; a live one is refused below.
    const owner=await first(tx,"SELECT pronunciation_job_id FROM library_spend_operations WHERE id=$1 AND kind='pronunciation'",[id]);
    if(owner)await expire(tx,owner.pronunciation_job_id);
    const row=await first(tx,`SELECT provider_id,pronunciation_job_id FROM library_spend_operations
      WHERE id=$1 AND kind='pronunciation' AND state='unknown' FOR UPDATE`,[id]);
    if(!row)throw new LibraryError('reading_spend_not_unknown',409);
    const code=await settleSubmittedOperation(tx,id,{actualMicros,providerID:row.provider_id,errorCode:'reading_usage_reconciled'});
    return {id,actualMicros,code};
  });
}
export async function requeueReading(database,key) {
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/u.test(key))throw new LibraryError('invalid_reading_job',400);
  const row=await first(database,`UPDATE pronunciation_jobs j SET state='queued',attempts=0,error_code=NULL,eligible_at=now()
    WHERE j.id=$1 AND j.state IN ('failed','unknown')
      AND NOT EXISTS (SELECT 1 FROM library_spend_operations o WHERE o.pronunciation_job_id=j.id AND o.state='unknown')
    RETURNING state`,[key]);
  if(!row)throw new LibraryError('reading_not_retryable',409);
  return row;
}
