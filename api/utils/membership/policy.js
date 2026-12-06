// Product identifiers are durable API data. Localized price/period copy comes from StoreKit.
export const PRODUCTS=Object.freeze({
  'com.hongkuntian.Lyrica.pro.monthly':{tier:'pro',period:'month'},
  'com.hongkuntian.Lyrica.pro.annual':{tier:'pro',period:'year'}
});
// One membership tier. Free accounts can read a few existing shared-library
// translations each rolling week; a song stays readable once opened.
export const FREE=Object.freeze({libraryTranslationsPerWeek:3,windowDays:7});
// Pro is one shared monthly allowance of units. The app shows it as a
// percentage (1 unit = 0.5%). Saved, cached, coalesced and joined results are free.
// nearbyTwo/nearbyFive price one "Prepare nearby lines" batch of 2 or 3-5 missing lines.
// fastTranslation is a new song translation the member asked to run on the Fast tier. It is
// twice a Standard one, matching the provider's Fast price; the owner sets the final number before launch.
export const ALLOWANCE=Object.freeze({units:200,costs:Object.freeze({translation:4,fastTranslation:8,explanation:1,line:2,nearbyTwo:3,nearbyFive:4})});
// One switch for the Fast choice: the library handler admits it and the membership
// snapshot reports its cost only while this is true. The app shows the choice only
// when it sees the cost, so setting this to false withdraws Fast everywhere at once.
export const FAST_TRANSLATIONS=true;
// Each use is recorded under its ledger kind. Rows from before the shared pool
// carry no units and count with these weights.
export const USES=Object.freeze({translation:'translation',explanation:'study',line:'study'});
export const LEGACY_UNITS=Object.freeze({translation:4,study:1});
export const batchUnits=size=>size===2?ALLOWANCE.costs.nearbyTwo:ALLOWANCE.costs.nearbyFive;
export const validBatch=batch=>batch!=null&&typeof batch==='object'&&!Array.isArray(batch)&&Object.keys(batch).sort().join()==='batchID,size'&&
  typeof batch.batchID==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batch.batchID)&&Number.isInteger(batch.size)&&batch.size>=2&&batch.size<=5;
export const PREVIEW=Object.freeze({seconds:600,requests:200});
// A verified TestFlight install keeps Pro for this long after its latest check-in.
export const TESTFLIGHT=Object.freeze({days:7});
export const first=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0]??null;

// Sandbox is a deployment choice for isolated billing QA. The old dual-mode flag
// cannot change which environment has authority over accounts and allowances.
export function storeEnvironment(env=process.env) {
  const environment=env.LYRICA_STORE_ENVIRONMENT??'Production';
  if(environment!=='Production'&&environment!=='Sandbox')throw new Error('invalid_store_environment');
  return environment;
}

// Monthly anniversaries retain the original day, including Jan 31 -> Feb 28 -> Mar 31.
export function monthlyPeriod(anchor,now) {
  anchor=new Date(anchor);now=new Date(now);
  if(!Number.isFinite(+anchor)||!Number.isFinite(+now)||now<anchor)throw new RangeError('invalid_period');
  const boundary=offset=>{
    const year=anchor.getUTCFullYear(),month=anchor.getUTCMonth()+offset;
    const last=new Date(Date.UTC(year,month+1,0)).getUTCDate();
    return new Date(Date.UTC(year,month,Math.min(anchor.getUTCDate(),last),anchor.getUTCHours(),anchor.getUTCMinutes(),anchor.getUTCSeconds(),anchor.getUTCMilliseconds()));
  };
  let index=(now.getUTCFullYear()-anchor.getUTCFullYear())*12+now.getUTCMonth()-anchor.getUTCMonth();
  if(boundary(index)>now)index--;
  return {start:boundary(index),end:boundary(index+1)};
}

export function transactionFields(value,{bundleID,environment,now=new Date()}={}) {
  const product=PRODUCTS[value?.productId];
  if(!product||value.bundleId!==bundleID||value.environment!==environment||value.type!=='Auto-Renewable Subscription'||
     !/^[0-9]{1,40}$/.test(value.originalTransactionId??'')||!/^[0-9]{1,40}$/.test(value.transactionId??'')||
     // Offer-code redemptions carry no appAccountToken; a present one must be a UUID.
     (value.appAccountToken!=null&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.appAccountToken))||
     ![value.purchaseDate,value.expiresDate,value.signedDate].every(Number.isSafeInteger)||
     (value.originalPurchaseDate!==undefined&&(!Number.isSafeInteger(value.originalPurchaseDate)||value.originalPurchaseDate<0||value.originalPurchaseDate>value.purchaseDate))||
     value.purchaseDate<0||value.purchaseDate>=value.expiresDate||value.signedDate>+now+300000||
     value.inAppOwnershipType!=='PURCHASED')throw new Error('invalid_transaction');
  return {originalID:value.originalTransactionId,transactionID:value.transactionId,productID:value.productId,
    tier:product.tier,environment,appAccountToken:value.appAccountToken?.toLowerCase()??null,
    starts:new Date(value.originalPurchaseDate??value.purchaseDate),expires:new Date(value.expiresDate),signedAt:new Date(value.signedDate),
    revoked:value.revocationDate!=null||value.isUpgraded===true};
}
