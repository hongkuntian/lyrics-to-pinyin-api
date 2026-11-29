import {withAppAuth} from './utils/app-auth/http.js';
import {database} from './utils/song-library/database.js';
import {LibraryError} from './utils/song-library/store.js';
import {MembershipStore} from './utils/membership/store.js';
import {ApplePurchaseVerifier} from './utils/membership/apple-purchases.js';
// Proof verification is optional work on a status read: bounded, so the
// snapshot still returns promptly when Apple's certificate checks are slow.
const PROOF_DEADLINE_MS=3000;
export function createMembershipHandler({store,verifier,authStore,libraryStore,logger=console,proofDeadlineMs=PROOF_DEADLINE_MS}={}) {
  let purchases=verifier;
  const purchaseVerifier=()=>purchases??=new ApplePurchaseVerifier();
  return withAppAuth(async(req,res)=>{
    const fields={status:['signedAppTransaction'],transaction:['signedTransaction','restore'],preview:['activityID','recordingID','deviceToken']},body=req.body;
    if(!Object.hasOwn(fields,body.action)||Object.keys(body).some(k=>!['action',...fields[body.action]].includes(k))||
      (body.restore!==undefined&&body.restore!=='true'))throw new LibraryError('invalid_request',400);
    const members=store??new MembershipStore(database(),{logger}),userID=req.lyricaUser.id;
    let result;
    if(body.action==='status') {
      // A TestFlight install proves itself with each status read. A refused or
      // unverifiable proof never blocks the read; the account stays as it was.
      if(body.signedAppTransaction!==undefined) {
        // An attempt that misses its deadline never writes afterwards.
        let timer,expired=false;const presentedAt=new Date(),deadline=new Date(+presentedAt+proofDeadlineMs);
        const proof=(async()=>{
          const appTransactionID=await purchaseVerifier().testFlightInstall(body.signedAppTransaction);
          if(!appTransactionID)return logger.warn?.({event:'testflight_access_refused',reason:'not_testflight'});
          if(expired)return;
          if(!await members.recordTestFlight(userID,appTransactionID,{presentedAt,deadline}))logger.warn?.({event:'testflight_access_refused',reason:'revoked_superseded_or_late'});
        })().catch(error=>logger.warn?.({event:'testflight_access_refused',reason:error?.code??'error'}));
        await Promise.race([proof,new Promise(resolve=>{timer=setTimeout(()=>{expired=true;logger.warn?.({event:'testflight_access_refused',reason:'timeout'});resolve();},proofDeadlineMs);})]);
        clearTimeout(timer);
      }
      result=await members.snapshot(userID);
    }
    else if(body.action==='preview')result=await members.claimPreview(userID,body,{bundleID:req.lyricaUser.bundleID});
    else result=await members.recordTransaction(userID,await purchaseVerifier().transaction(body.signedTransaction),
      // Restore Purchases may move a purchase to this account; the automatic sync never does.
      {restore:body.restore==='true'});
    return res.status(200).json({version:1,...result});
  },{authStore,libraryStore,logger,route:'membership'});
}
export default createMembershipHandler();
