import {randomUUID} from 'node:crypto';
import {arabicAnnotation,generateArabicReadings,readingEligible,readingRequests} from '../arabic-readings.js';
import {pronunciationKey} from '../pronunciation-aids.js';
import {budget,checkBudget,settleSubmittedOperation} from './spending.js';
import {LibraryError,SongLibraryStore} from './store.js';
import {reservationMicros} from './translation.js';

// A generated pronunciation profile is written by a model once per lyric source and shared by every
// reader through pronunciation_aids. The first request queues one job and dispatches it after the
// response; later requests poll. Jobs record no reader: daily and monthly job caps, the running cap
// and the Song Library budget bound the spend.
const first=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0]??null;
const utcDay="(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
const utcMonth="(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
// Longer than the function's 300 s limit, so a lease expires only once its worker is gone.
const leaseWindow="interval '6 minutes'";
const expired=`started_at<=clock_timestamp()-${leaseWindow}`;
const final=new Set(['provider_refused','provider_configuration_changed','cost_reservation_exceeded','source_too_large','invalid_pronunciation_source']);
const validLimit=(value,fallback)=>typeof value==='string'&&/^\d{1,6}$/u.test(value)?Number(value):fallback;

export function readingLimits(env=process.env) {
  return {daily:validLimit(env.LYRICA_GENERATED_READINGS_DAILY,40),monthly:validLimit(env.LYRICA_GENERATED_READINGS_MONTHLY,400),running:4};
}

const generators={'ar-latin':{eligible:readingEligible,bodies:doc=>readingRequests(doc),generate:generateArabicReadings,annotate:arabicAnnotation}};

export function generatedReadingService(store,{apiKey,limits=readingLimits(),selectionRevision,generate,logger=console}={}) {
  const db=store.db;
  const enabled=Boolean(apiKey&&limits.daily&&limits.monthly);
  const current=(tx,doc)=>new SongLibraryStore(tx).isGenerationDocumentCurrent(doc,selectionRevision);
  const job=key=>first(db,`SELECT state,eligible_at<=now() AS due,${expired} AS expired FROM pronunciation_jobs WHERE id=$1`,[key]);
  const aid=(tx,key)=>first(tx,'SELECT annotation FROM pronunciation_aids WHERE id=$1',[key]);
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

  async function expire(tx,key=null) {
    await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
    const stale=await tx.query(`SELECT id,operation_id,attempts FROM pronunciation_jobs
      WHERE state='running' AND ${expired} AND ($1::text IS NULL OR id=$1) FOR UPDATE`,[key]);
    for(const row of stale.rows) {
      // The provider may still have charged: the reservation stays held as unknown spend.
      await settleSubmittedOperation(tx,row.operation_id,{actualMicros:null,errorCode:'reading_worker_expired'});
      await tx.query(`UPDATE pronunciation_jobs SET state=$2,operation_id=NULL,error_code='reading_worker_expired',
        eligible_at=clock_timestamp() WHERE id=$1`,[row.id,row.attempts<3?'queued':'failed']);
    }
    return stale.rows.length;
  }

  /** The reader's view: ready with the annotation, running while a job is queued or working, otherwise unavailable. */
  async function request(doc,profile) {
    const key=pronunciationKey(doc,profile.id);
    const ready=await aid(db,key);
    if(ready)return {result:{state:'ready',pronunciation:ready.annotation},dispatch:null};
    let row=await job(key);
    if(!row&&enabled) {await admit(doc,profile,key);row=await job(key);}
    if(row?.state==='running'&&row.expired) {await db.transaction(tx=>expire(tx,key));row=await job(key);}
    if(row?.state==='ready') {
      const saved=await aid(db,key);
      if(saved)return {result:{state:'ready',pronunciation:saved.annotation},dispatch:null};
    }
    const working=enabled&&(row?.state==='running'||row?.state==='queued'&&row.due);
    return {result:{state:working?'running':'unavailable'},dispatch:working&&row.state==='queued'?key:null};
  }

  async function claim(key,doc,profile) {
    return db.transaction(async tx=>{
      const settings=await first(tx,'SELECT * FROM library_settings WHERE id=1 FOR UPDATE');
      if(!settings?.enabled)return null;
      const row=await first(tx,'SELECT *,eligible_at<=now() AS due FROM pronunciation_jobs WHERE id=$1 FOR UPDATE',[key]);
      if(row?.state!=='queued'||!row.due||row.document_id!==doc.id||row.source_hash!==doc.sourceHash)return null;
      const generator=generatorFor(profile);
      if(row.engine_version!==profile.engineVersion||!generator.eligible(doc)||!await current(tx,doc)) {
        await tx.query("UPDATE pronunciation_jobs SET state='obsolete' WHERE id=$1",[key]);
        return null;
      }
      const running=await first(tx,`SELECT count(*) AS n FROM pronunciation_jobs WHERE state='running' AND NOT (${expired})`);
      if(Number(running.n)>=limits.running)return null;
      const bodies=generator.bodies(doc),reserved=bodies.reduce((sum,body)=>sum+reservationMicros(body),0);
      try {checkBudget(settings,await budget(tx),reserved);}
      catch(error) {
        if(!(error instanceof LibraryError&&error.status===429))throw error;
        // Try again after an hour; until then readers see no reading line.
        await tx.query("UPDATE pronunciation_jobs SET eligible_at=clock_timestamp()+interval '1 hour',error_code=$2 WHERE id=$1",[key,error.code]);
        return null;
      }
      const operation=randomUUID();
      await tx.query(`INSERT INTO library_spend_operations(id,operation_key,kind,pronunciation_job_id,state,reserved_micros,accounted_micros)
        VALUES($1,$2,'pronunciation',$3,'reserved',$4,$4)`,[operation,`pronunciation:${operation}`,key,reserved]);
      await tx.query("UPDATE library_spend_operations SET state='submitted',submitted_at=clock_timestamp() WHERE id=$1",[operation]);
      await tx.query(`UPDATE pronunciation_jobs SET state='running',operation_id=$2,started_at=clock_timestamp(),
        attempts=attempts+1,error_code=NULL WHERE id=$1`,[key,operation]);
      return {operation,attempts:row.attempts+1,bodies};
    });
  }

  /** Generate, settle the spend and store the shared annotation. Returns the job's next state. */
  async function run(key,doc,profile) {
    if(!enabled)return 'deferred';
    const claimed=await claim(key,doc,profile);
    if(!claimed)return 'deferred';
    const generator=generatorFor(profile);
    let result,error;
    try {result=await (generate??generator.generate)(doc,{apiKey,bodies:claimed.bodies});}
    catch(failure) {error=failure;}
    const micros=error?error.actualMicros:result.actualMicros;
    const charged=Number.isSafeInteger(micros)&&micros>=0?micros:null;
    const reason=error?(error.code??'reading_generation_failed'):charged===null?'reading_usage_unknown':null;
    const providerID=(error?.providerResponse??result?.response)?.id;
    return db.transaction(async tx=>{
      await tx.query('SELECT id FROM library_settings WHERE id=1 FOR UPDATE');
      const row=await first(tx,'SELECT operation_id FROM pronunciation_jobs WHERE id=$1 FOR UPDATE',[key]);
      const matches=row?.operation_id===claimed.operation;
      const operation=await first(tx,'SELECT state FROM library_spend_operations WHERE id=$1 FOR UPDATE',[claimed.operation]);
      // A late reply after its lease expired settles only its own spend.
      if(!matches&&(operation?.state!=='unknown'||charged===null))return 'unknown';
      const code=await settleSubmittedOperation(tx,claimed.operation,{actualMicros:charged,
        providerID:typeof providerID==='string'&&providerID.length<=200?providerID:null,errorCode:reason});
      if(!matches)return 'unknown';
      let state='ready';
      if(error||code||charged===null) {
        // Unknown spend keeps its reservation held; the job may still retry within its three attempts.
        state=final.has(code??reason)||claimed.attempts>=3?'failed':'queued';
        logger.error('generated_reading_failed',{profile:profile.id,code:code??reason,detail:error?.detail});
      } else if(await current(tx,doc)) {
        const annotation=generator.annotate(doc,profile,key,result.content);
        await tx.query(`INSERT INTO pronunciation_aids(id,document_id,source_hash,profile_id,profile_version,engine_version,annotation)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
          [key,doc.id,doc.sourceHash,profile.id,profile.version,profile.engineVersion,JSON.stringify(annotation)]);
      } else state='obsolete';
      // A first failure retries at once while the reader is still waiting; later ones back off.
      await tx.query(`UPDATE pronunciation_jobs SET state=$2,operation_id=NULL,error_code=$3,
        eligible_at=clock_timestamp()+($4*interval '1 minute') WHERE id=$1`,
        [key,state,state==='ready'?null:code??reason,claimed.attempts<=1?0:claimed.attempts*5]);
      return state;
    });
  }

  return {enabled,request,run};
}
