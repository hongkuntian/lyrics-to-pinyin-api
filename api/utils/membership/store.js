import {randomUUID,createHash} from 'node:crypto';
import {LibraryError} from '../song-library/store.js';
import {first,monthlyPeriod,PRODUCTS,FREE,ALLOWANCE,FAST_TRANSLATIONS,USES,LEGACY_UNITS,batchUnits,validBatch,PREVIEW,TESTFLIGHT,storeEnvironment} from './policy.js';
import {DeviceCheckError,defaultDeviceCheck,rejectedDeviceToken,validDeviceToken} from './device-check.js';

async function account(db,userID,{lock=false,includeDisabled=false}={}) {
  const user=await first(db,`SELECT * FROM library_users WHERE id=$1${includeDisabled?'':' AND NOT disabled'}${lock?' FOR UPDATE':''}`,[userID]);
  if(!user)throw new LibraryError('unauthorized',401);
  return user;
}
// A purchase comes first. On the production deployment only, a verified
// TestFlight install is Pro too, shaped like a subscription so every Pro check
// and allowance treats it the same way. Billing QA tests real purchases.
async function entitlement(db,userID,now) {
  const sub=await first(db,`SELECT * FROM membership_subscriptions WHERE user_id=$1 AND NOT revoked AND tier='pro'
    AND period_start<=$2 AND expires_at>$2 AND environment=$3 ORDER BY expires_at DESC LIMIT 1`,[userID,now,storeEnvironment()]);
  if(sub||storeEnvironment()!=='Production')return sub;
  const beta=await first(db,`SELECT * FROM membership_testflight_access WHERE user_id=$1 AND NOT revoked
    AND anchor_at<=$2 AND expires_at>$2 ORDER BY expires_at DESC LIMIT 1`,[userID,now]);
  // Keyed by the Apple app transaction, so the allowance follows it across accounts like a purchase.
  return beta&&{tier:'pro',original_transaction_id:`testflight:${beta.app_transaction_id}`,period_start:beta.anchor_at,expires_at:beta.expires_at,testflight:true};
}
export async function hasActivePro(db,userID) {
  const {now}=await first(db,'SELECT now() AS now');
  return Boolean(await entitlement(db,userID,now));
}
// One shared pool per paid monthly period. Translation and Study rows keep
// their own grant kinds but share the period key, so the pool sums both.
function poolTerms(sub,now) {
  if(!sub)return null;
  // TestFlight access rolls forward with each check-in, so its allowance
  // resets on the monthly anniversary rather than at the access deadline.
  const period=monthlyPeriod(sub.period_start,now),end=sub.testflight?period.end:new Date(Math.min(+period.end,+new Date(sub.expires_at)));
  return {key:`pro:${sub.original_transaction_id}:${period.start.toISOString()}`,limit:ALLOWANCE.units,expires:end};
}
const LIBRARY_GRANT='library-free-v1';
// One durable, idempotent ledger row per account and song document.
function unlockOperation(userID,documentID) {
  const hex=createHash('sha256').update(`library-translation:${userID}:${documentID}`).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-${(8|parseInt(hex[16],16)&3).toString(16)}${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
// A new account created on a device that recently created one (DeviceCheck)
// has its free allowance held: nothing remains until the hold ends.
async function libraryWindow(db,user,now) {
  const since=new Date(+new Date(now)-FREE.windowDays*86400000);
  const rows=(await db.query(`SELECT u.created_at FROM membership_usage u JOIN membership_grants g ON g.id=u.grant_id
    WHERE g.user_id=$1 AND g.period_key=$2 AND u.state='consumed' AND u.created_at>$3 ORDER BY u.created_at`,[user.id,LIBRARY_GRANT,since])).rows;
  const limit=FREE.libraryTranslationsPerWeek,used=rows.length;
  const held=user.free_allowance_held_until!=null&&new Date(user.free_allowance_held_until)>new Date(now);
  if(held)return {unlimited:false,limit,used:Math.min(used,limit),remaining:0,nextAvailableAt:new Date(user.free_allowance_held_until).toISOString()};
  const nextAvailableAt=used>=limit&&rows.length?new Date(+new Date(rows[used-limit].created_at)+FREE.windowDays*86400000).toISOString():null;
  return {unlimited:false,limit,used:Math.min(used,limit),remaining:Math.max(0,limit-used),nextAvailableAt};
}
// A paid period's allowance belongs to the subscription, not the account:
// usage counts every account that held it, so Restore never refills it.
async function poolUsed(db,periodKey) {
  return Number((await first(db,`SELECT coalesce(sum(coalesce(u.units,CASE u.kind WHEN 'translation' THEN $2::integer ELSE $3::integer END)),0) AS n
    FROM membership_usage u JOIN membership_grants g ON g.id=u.grant_id
    WHERE g.period_key=$1 AND u.state IN ('reserved','consumed')`,[periodKey,LEGACY_UNITS.translation,LEGACY_UNITS.study])).n);
}
// A "Prepare nearby lines" batch is quoted once. Its first admitted line
// reserves the batch's units and later lines reserve none; a released line
// gives its units back, so the next admitted line carries the charge.
async function batchCharge(db,userID,operationID,batch) {
  if(!validBatch(batch))throw new LibraryError('invalid_request',400);
  const rows=(await db.query(`SELECT operation_id,units,batch_size,state FROM membership_usage
    WHERE user_id=$1 AND batch_id=$2 AND operation_id<>$3`,[userID,batch.batchID.toLowerCase(),operationID])).rows;
  if(rows.some(row=>row.batch_size!==batch.size))throw new LibraryError('invalid_request',400);
  const admitted=rows.filter(row=>row.state!=='released');
  if(admitted.length>=batch.size)throw new LibraryError('study_batch_complete',409);
  return admitted.some(row=>row.units>0)?0:batchUnits(batch.size);
}

// Call inside the existing generation-admission transaction. The caller keeps
// provider budget admission, immutable job identity and cache/coalescing checks.
// use is translation, explanation (one selection) or line (one study-line job);
// batch {batchID,size} prices a line as part of one Prepare nearby lines quote.
// fast asks for a translation at the Fast charge. When the pool covers a Standard
// translation but not a Fast one, the Standard charge is reserved instead. The
// result says which was reserved; accounts that are never charged keep what they asked for.
export async function reserveMemberUsage(db,userID,operationID,use,{batch=null,fast=false}={}) {
  if(!Object.hasOwn(USES,use)||(batch&&use!=='line')||(fast&&use!=='translation'))throw new LibraryError('invalid_usage',500);
  const kind=USES[use];
  const user=await account(db,userID,{lock:true});
  if(user.access_kind==='beta'||user.unlimited_generation)return {fast};
  const previous=await first(db,'SELECT * FROM membership_usage WHERE operation_id=$1',[operationID]);
  if(previous) {
    if(previous.user_id!==userID||previous.kind!==kind)throw new LibraryError('usage_conflict',409);
    if(previous.state!=='released')return {fast:fast&&previous.units>ALLOWANCE.costs.translation};
  }
  const now=(await first(db,'SELECT now() AS now')).now,sub=await entitlement(db,userID,now);
  const terms=poolTerms(sub,now);
  if(!terms)throw new LibraryError('membership_required',403);
  await db.query(`INSERT INTO membership_grants(id,user_id,kind,period_key,allowance,expires_at)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,kind,period_key) DO NOTHING`,[randomUUID(),userID,kind,terms.key,terms.limit,terms.expires]);
  const grant=await first(db,'SELECT * FROM membership_grants WHERE user_id=$1 AND kind=$2 AND period_key=$3 FOR UPDATE',[userID,kind,terms.key]);
  if(!grant)throw new LibraryError('membership_required',403);
  let units=batch?await batchCharge(db,userID,operationID,batch):ALLOWANCE.costs[use];
  const used=units>0?await poolUsed(db,terms.key):0;
  if(fast) {
    if(used+ALLOWANCE.costs.fastTranslation<=terms.limit)units=ALLOWANCE.costs.fastTranslation;
    else fast=false;
  }
  if(units>0&&used+units>terms.limit)throw new LibraryError('membership_allowance_exhausted',429);
  await db.query(`INSERT INTO membership_usage(operation_id,user_id,grant_id,kind,state,units,batch_id,batch_size) VALUES($1,$2,$3,$4,'reserved',$5,$6,$7)
    ON CONFLICT(operation_id) DO UPDATE SET grant_id=$3,state='reserved',units=$5,batch_id=$6,batch_size=$7 WHERE membership_usage.state='released'`,
    [operationID,userID,grant.id,kind,units,batch?batch.batchID.toLowerCase():null,batch?.size??null]);
  return {fast};
}
// standardTier: the provider ran a Fast request on its Standard tier, so a Fast
// reservation settles at the Standard charge. Any larger translation charge is a
// Fast one, including a job reserved before the Fast price last changed.
export async function settleMemberUsage(db,operationID,success,{standardTier=false}={}) {
  await db.query(`UPDATE membership_usage SET state=$2,units=CASE WHEN $3 AND kind='translation' AND units>$4 THEN $4 ELSE units END
    WHERE operation_id=$1 AND state='reserved'`,[operationID,success?'consumed':'released',standardTier,ALLOWANCE.costs.translation]);
}

// Gates delivery of an existing shared translation. Members, beta and unlimited
// accounts always read. A free account reads songs it already opened; opening a
// new song needs an explicit unlock and uses one of its weekly library reads.
export async function admitLibraryTranslation(database,userID,documentID,{unlock=false}={}) {
  return database.transaction(async db=>{
    const user=await account(db,userID,{lock:true});
    if(user.access_kind==='beta'||user.unlimited_generation)return 'open';
    const now=(await first(db,'SELECT now() AS now')).now;
    if(await entitlement(db,userID,now))return 'open';
    const operation=unlockOperation(userID,documentID);
    if(await first(db,"SELECT 1 FROM membership_usage WHERE operation_id=$1 AND state='consumed'",[operation]))return 'open';
    if(!unlock)return 'locked';
    if((await libraryWindow(db,user,now)).remaining<=0)throw new LibraryError('library_translation_limit',403);
    await db.query(`INSERT INTO membership_grants(id,user_id,kind,period_key,allowance) VALUES($1,$2,'translation',$3,$4)
      ON CONFLICT(user_id,kind,period_key) DO NOTHING`,[randomUUID(),userID,LIBRARY_GRANT,FREE.libraryTranslationsPerWeek]);
    const grant=await first(db,"SELECT id FROM membership_grants WHERE user_id=$1 AND kind='translation' AND period_key=$2",[userID,LIBRARY_GRANT]);
    await db.query(`INSERT INTO membership_usage(operation_id,user_id,grant_id,kind,state) VALUES($1,$2,$3,'translation','consumed')
      ON CONFLICT(operation_id) DO NOTHING`,[operation,userID,grant.id]);
    return 'open';
  });
}

// A preview is only for an account whose Live Lyrics is not already included
// (snapshot liveLyricsIncluded): beta, unlimited, a member, or relay_access
// 'everyone' get 400 invalid_request, as the app never offers it to them.
async function previewNeeded(db,user,settings) {
  if(user.access_kind==='beta')throw new LibraryError('invalid_request',400);
  if(!settings?.live_enabled)throw new LibraryError('live_lyrics_unavailable',503);
  if(user.unlimited_generation===true||settings.relay_access==='everyone'||
    await entitlement(db,user.id,(await first(db,'SELECT now() AS now')).now))throw new LibraryError('invalid_request',400);
}

export class MembershipStore {
  constructor(db,{now=()=>new Date(),deviceCheck=defaultDeviceCheck(),logger=console,fastTranslations=FAST_TRANSLATIONS}={}) {
    this.db=db;this.now=now;this.deviceCheck=deviceCheck;this.logger=logger;this.fastTranslations=fastTranslations;
  }
  async snapshot(userID) {
    const user=await account(this.db,userID),now=this.now();
    const settings=await first(this.db,'SELECT * FROM membership_settings WHERE id=1');
    if(!settings)throw new LibraryError('membership_unavailable',503);
    const sub=await entitlement(this.db,userID,now),terms=poolTerms(sub,now);
    const limit=terms?.limit??0,used=terms?Math.min(limit,await poolUsed(this.db,terms.key)):0,remaining=limit-used,resetsAt=terms?.expires.toISOString()??null;
    // The Fast cost is reported only while Fast is admitted; without it the app hides the choice.
    const {fastTranslation,...standardCosts}=ALLOWANCE.costs;
    const allowance={limit,used,remaining,resetsAt,costs:this.fastTranslations?{...ALLOWANCE.costs}:standardCosts};
    // Builds before the shared pool read these two; both are views of the pool.
    const translationLimit=limit/ALLOWANCE.costs.translation,translationRemaining=Math.floor(remaining/ALLOWANCE.costs.translation);
    const allowances={translation:{limit:translationLimit,used:translationLimit-translationRemaining,remaining:translationRemaining,resetsAt},
      study:{limit,used,remaining,resetsAt}};
    const beta=user.access_kind==='beta',unlimited=user.unlimited_generation===true;
    const unlimitedReading=beta||unlimited||!!sub;
    const libraryTranslations=unlimitedReading?{unlimited:true,limit:null,used:0,remaining:null,nextAvailableAt:null}:await libraryWindow(this.db,user,now);
    const preview=await first(this.db,'SELECT * FROM membership_preview_claims WHERE user_id=$1',[userID]);
    // The relay admits this account right now without a preview.
    const liveLyricsIncluded=settings.live_enabled===true&&(beta||unlimited||!!sub||settings.relay_access==='everyone');
    return {account:{id:userID,kind:user.access_kind,appAccountToken:user.app_account_token},
      tier:sub?.tier??'free',expiresAt:sub?new Date(sub.expires_at).toISOString():null,access:sub?(sub.testflight?'testflight':'subscription'):null,isBeta:beta,
      generationUnlimited:unlimited,allowance,allowances,libraryTranslations,liveLyricsIncluded,
      preview:{available:!beta&&!preview&&settings.live_enabled===true&&!liveLyricsIncluded,expiresAt:preview?new Date(preview.expires_at).toISOString():null},
      capabilities:{purchases:settings.purchases_enabled,liveLyrics:settings.live_enabled,widgets:settings.widgets_enabled,carPlay:settings.carplay_enabled},
      products:Object.entries(PRODUCTS).map(([id,value])=>({id,...value}))};
  }
  // The caller has verified Apple's signed Sandbox app transaction for this app.
  // The account presenting it becomes its only holder; a revoked one stays
  // revoked. Billing QA (a Sandbox deployment) never grants Pro this way.
  // `presentedAt` is when the status read carrying the proof arrived: a slower,
  // older presentation never takes the grant from another account. The holder's
  // own check-ins always extend it. `deadline` (this instance's clock) bounds the
  // write: past it nothing is written, and the statement may run only for the
  // time left, so it can't land after the status read answered.
  async recordTestFlight(userID,appTransactionID,{presentedAt=this.now(),deadline=null}={}) {
    if(storeEnvironment()!=='Production')return false;
    if(typeof appTransactionID!=='string'||!/^[A-Za-z0-9-]{1,64}$/.test(appTransactionID))throw new LibraryError('invalid_transaction',403);
    await account(this.db,userID);
    const left=()=>deadline===null?null:Math.floor(+new Date(deadline)-Date.now());
    if(left()!==null&&left()<=0)return false;
    try {
      return await this.db.transaction(async db=>{
        // Measured again once a connection is held: waiting for one isn't covered by the timeout.
        const remaining=left();
        if(remaining!==null&&remaining<=0)return false;
        if(remaining!==null)await db.query(`SET LOCAL statement_timeout=${remaining}`);
        const row=await first(db,`INSERT INTO membership_testflight_access(app_transaction_id,user_id,verified_at,expires_at)
          VALUES($1,$2,$4,$4::timestamptz+($3*interval '1 day'))
          ON CONFLICT(app_transaction_id) DO UPDATE SET user_id=EXCLUDED.user_id,
            verified_at=GREATEST(membership_testflight_access.verified_at,EXCLUDED.verified_at),
            expires_at=GREATEST(membership_testflight_access.expires_at,EXCLUDED.expires_at)
          WHERE NOT membership_testflight_access.revoked
            AND (membership_testflight_access.user_id=EXCLUDED.user_id OR membership_testflight_access.verified_at<EXCLUDED.verified_at)
          RETURNING user_id`,[appTransactionID,userID,TESTFLIGHT.days,new Date(presentedAt)]);
        return row?.user_id===userID;
      });
    } catch(error) {
      if(error?.code==='57014')return false;   // statement_timeout: the read already answered
      throw error;
    }
  }
  // Ownership follows original_transaction_id. A first record goes to this
  // account when the purchase's appAccountToken is this account's, absent
  // (offer codes) or no current account's, or on Restore. A purchase recorded
  // for another account moves here only on Restore.
  async recordTransaction(userID,value,{restore=false,serverNotification=false}={}) {
    if(value.environment!==storeEnvironment())throw new LibraryError('purchase_environment_mismatch',403);
    await this.db.transaction(async db=>{
      const user=await account(db,userID,{lock:true,includeDisabled:serverNotification});
      const previous=await first(db,'SELECT * FROM membership_subscriptions WHERE original_transaction_id=$1 FOR UPDATE',[value.originalID]);
      if(previous&&previous.environment!==value.environment)throw new LibraryError('purchase_account_mismatch',403);
      if(previous&&previous.user_id!==userID) {
        if(serverNotification||!restore)throw new LibraryError('purchase_account_mismatch',403);
        await db.query('UPDATE membership_subscriptions SET user_id=$2,verified_at=now() WHERE original_transaction_id=$1',[value.originalID,userID]);
      } else if(!previous&&!serverNotification&&!restore&&value.appAccountToken!=null&&value.appAccountToken!==user.app_account_token&&
        await first(db,'SELECT 1 FROM library_users WHERE app_account_token=$1 AND NOT disabled',[value.appAccountToken]))
        throw new LibraryError('purchase_account_mismatch',403);
      if(previous&&(new Date(previous.signed_at)>value.signedAt||
        (+new Date(previous.signed_at)===+value.signedAt&&(previous.revoked||!value.revoked))))return;
      // A concurrent first record can win the insert race: Restore still takes
      // ownership, and any other caller learns it lost instead of silently
      // receiving a snapshot without the purchase.
      const recorded=await first(db,`INSERT INTO membership_subscriptions(original_transaction_id,user_id,transaction_id,product_id,tier,environment,
        app_account_token,period_start,expires_at,revoked,signed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(original_transaction_id) DO UPDATE SET
          user_id=CASE WHEN $12::boolean THEN EXCLUDED.user_id ELSE membership_subscriptions.user_id END,
          transaction_id=$3,product_id=$4,tier=$5,environment=$6,
          period_start=$8,expires_at=$9,revoked=$10,signed_at=$11,verified_at=now()
        WHERE membership_subscriptions.environment=EXCLUDED.environment
        RETURNING user_id`,
        [value.originalID,userID,value.transactionID,value.productID,value.tier,value.environment,value.appAccountToken,value.starts,value.expires,value.revoked,value.signedAt,
          restore&&!serverNotification]);
      if(recorded?.user_id!==userID)throw new LibraryError('purchase_account_mismatch',403);
    });
    return serverNotification?null:this.snapshot(userID);
  }
  // Server notifications never move a purchase: the recorded owner wins, then
  // the account whose appAccountToken the purchase carries.
  async applyNotification(id,value) {
    if(value.environment!==storeEnvironment())throw new LibraryError('purchase_environment_mismatch',403);
    if(await first(this.db,'SELECT 1 FROM membership_notifications WHERE id=$1',[id]))return;
    const owner=await first(this.db,'SELECT user_id FROM membership_subscriptions WHERE original_transaction_id=$1 AND environment=$2',[value.originalID,value.environment])??
      (value.appAccountToken==null?null:await first(this.db,'SELECT id AS user_id FROM library_users WHERE app_account_token=$1',[value.appAccountToken]));
    if(!owner)throw new LibraryError('purchase_account_not_found',409);
    await this.recordTransaction(owner.user_id,value,{serverNotification:true});
    await this.db.query('INSERT INTO membership_notifications(id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
  }
  #deviceCheckUnavailable(error) {
    // Never the device token, JWT or Apple's response body. A refused key is
    // our configuration, so it is logged at error level.
    const event={event:'devicecheck_unavailable',stage:'preview',
      reason:error===null?'unconfigured':error instanceof DeviceCheckError?error.reason:'error'};
    if(error instanceof DeviceCheckError&&error.kind==='credentials')this.logger.error?.(event);else this.logger.warn?.(event);
  }
  // One Live Lyrics preview per non-beta account and, with DeviceCheck, per
  // device (bit 1). A missing token, or one Apple rejects on both hosts, is
  // refused. Unconfigured or failing DeviceCheck allows the claim.
  async claimPreview(userID,{activityID,recordingID,deviceToken},{bundleID}={}) {
    if(typeof activityID!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(activityID)||typeof recordingID!=='string'||!recordingID||recordingID.length>128||
      (deviceToken!==undefined&&!validDeviceToken(deviceToken)))
      throw new LibraryError('invalid_request',400);
    // A retry or repeat claim is answered without asking Apple.
    const claimed=await first(this.db,'SELECT activity_id,recording_id FROM membership_preview_claims WHERE user_id=$1',[userID]);
    if(claimed){if(claimed.activity_id===activityID&&claimed.recording_id===recordingID)return this.snapshot(userID);throw new LibraryError('live_preview_used',403);}
    // Refuse before asking Apple when the preview would change nothing.
    await previewNeeded(this.db,await account(this.db,userID),await first(this.db,'SELECT * FROM membership_settings WHERE id=1'));
    let mark=false;
    if(!this.deviceCheck.configured)this.#deviceCheckUnavailable(null);
    else if(deviceToken===undefined)throw new LibraryError('live_preview_used',403);
    else {
      let bits=null;
      try{bits=await this.deviceCheck.query(deviceToken,{bundleID});}
      catch(error){if(rejectedDeviceToken(error))throw new LibraryError('live_preview_used',403);this.#deviceCheckUnavailable(error);}
      if(bits?.bit1)throw new LibraryError('live_preview_used',403);
      mark=bits!==null;
    }
    await this.db.transaction(async db=>{
      const settings=await first(db,'SELECT * FROM membership_settings WHERE id=1 FOR UPDATE');
      await previewNeeded(db,await account(db,userID,{lock:true}),settings);
      const previous=await first(db,'SELECT * FROM membership_preview_claims WHERE user_id=$1',[userID]);
      if(previous){if(previous.activity_id===activityID&&previous.recording_id===recordingID)return;throw new LibraryError('live_preview_used',403);}
      const daily=Number((await first(db,"SELECT count(*) AS n FROM membership_preview_claims WHERE claimed_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'")).n);
      if(daily>=settings.preview_daily_limit)throw new LibraryError('live_preview_temporarily_unavailable',503);
      await db.query(`INSERT INTO membership_preview_claims(user_id,activity_id,recording_id,expires_at)
        VALUES($1,$2,$3,now()+($4*interval '1 second'))`,[userID,activityID,recordingID,PREVIEW.seconds]);
    });
    // Mark the device only once the claim exists.
    if(mark)try{await this.deviceCheck.setBit(deviceToken,{bundleID,bit:1});}catch(error){this.#deviceCheckUnavailable(error);}
    return this.snapshot(userID);
  }
}

// Each attempted relay request costs infrastructure even when APNs fails or a
// client repeats a sequence. Commit admission before the external push.
export async function admitMemberRelay(database,userID,input) {
  return database.transaction(async db=>{
    const settings=await first(db,'SELECT * FROM membership_settings WHERE id=1 FOR UPDATE');
    const user=await account(db,userID,{lock:true});
    if(user.access_kind==='beta'||user.unlimited_generation===true)return;
    if(!settings.live_enabled)throw new LibraryError('live_lyrics_unavailable',503);
    // relay_access 'everyone' (prerelease) admits without membership or
    // preview; the global budget and usage ledger still apply.
    const now=(await first(db,'SELECT now() AS now')).now;
    const included=settings.relay_access==='everyone'||!!await entitlement(db,userID,now);
    if(!included) {
      const preview=await first(db,'SELECT * FROM membership_preview_claims WHERE user_id=$1 FOR UPDATE',[userID]);
      if(!preview)throw new LibraryError('membership_required',403);
      if(preview.activity_id!==input.activityID||preview.recording_id!==input.state.recordingID)throw new LibraryError('live_preview_recording_mismatch',403);
      if(new Date(preview.expires_at)<=now||preview.request_count>=PREVIEW.requests)throw new LibraryError('live_preview_ended',403);
    }
    const total=Number((await first(db,"SELECT coalesce(sum(request_count),0) AS n FROM membership_relay_usage WHERE period_start=date_trunc('month',now() AT TIME ZONE 'UTC')::date")).n);
    if(total>=Number(settings.relay_monthly_limit))throw new LibraryError('live_lyrics_budget_exhausted',503);
    await db.query(`INSERT INTO membership_relay_usage(user_id,period_start,request_count)
      VALUES($1,date_trunc('month',now() AT TIME ZONE 'UTC')::date,1)
      ON CONFLICT(user_id,period_start) DO UPDATE SET request_count=membership_relay_usage.request_count+1`,[userID]);
    if(!included)await db.query('UPDATE membership_preview_claims SET request_count=request_count+1 WHERE user_id=$1',[userID]);
  });
}
