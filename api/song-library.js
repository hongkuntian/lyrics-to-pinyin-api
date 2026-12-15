import {contextAnnotationService,reportAnnotation} from './utils/song-library/context-annotations.js';
import {generatedReadingService} from './utils/song-library/generated-readings.js';
import {PreparedEditionStore} from './utils/prepared-editions/store.js';
import {preparedActions} from './utils/prepared-editions/service.js';
import {readPreparedContent,sharedPreparedReader} from './utils/prepared-editions/shared.js';
import {withLyricsDelivery} from './utils/lyrics-delivery.js';
import {isSpotifyRecording,spotifyBinding,missingSpotifyTimingDefault} from './utils/song-library/spotify-recording.js';
import {withAppAuth} from './utils/app-auth/http.js';
import {waitUntil} from '@vercel/functions';
import {performance} from 'node:perf_hooks';
import {createMusicRomanizeService,SELECTION_REVISION} from './music-romanize.js';
import {SongLibraryStore,LibraryError} from './utils/song-library/store.js';
import {database} from './utils/song-library/database.js';
import {hasHanLyricText} from './utils/lyric-language.js';
import {makeDocument,recordingRequest,requestKey,lyricRequestKey} from './utils/song-library/document.js';
import {validProviderDialectPair,sameProviderDialectPair} from './utils/provider-dialect.js';
import {lyricSourceNeedsRefresh} from './utils/timing-corrections.js';
import {hasEmbeddedLyricCredits} from './utils/lyric-annotations.js';
import {LEGACY_MODEL} from './utils/song-library/model-policy.js';
import {generate,requestBody,reservationMicros,translationRecipe} from './utils/song-library/translation.js';
import {translationDelivery} from './utils/song-library/translation-delivery.js';
import {lineSelections,lineKey,lineBody,generateLine,publicLine,LINE_RECIPE} from './utils/song-library/study-line.js';
import {executeTranslationJob} from './utils/song-library/translation-worker.js';
import {admitLibraryTranslation} from './utils/membership/store.js';
import {validBatch,FAST_TRANSLATIONS} from './utils/membership/policy.js';
import {publicDocument,publicTranslation} from './utils/song-library/public-content.js';
import {starterSongs,starterEvent,recordStarterEvent} from './utils/song-library/starter-songs.js';
import {sourceFeedbackEvent,feedbackDocument,recordSourceFeedback} from './utils/song-library/source-feedback.js';

import {TARGETS,canonicalTarget,environmentLanguagePolicy,requireDirection,capabilities} from './utils/song-library/languages.js';
import {selectionV2,explanationRecipe,selectionFor,explanationBody,explanationKey,generateExplanation} from './utils/song-library/study-explanation.js';
import {reserveExplanation,claimExplanation,finishExplanation,publicExplanation,existingExplanation} from './utils/song-library/study-store.js';

import {createLyricSourceLoader} from './utils/lyric-search.js';
import {permitsSpotifyTiming,corroborationPrimaryResponse} from './utils/spotify-corroboration-cache.js';
import {withDeadline} from './utils/fetch-json.js';
import {selectedSourceRequest,makeSelectedDocument} from './utils/song-library/selected-source.js';
import {annotationFor,pronunciationKey,enabledProfiles} from './utils/pronunciation-aids.js';
import {shouldRetainLyricDocument} from './utils/song-library/lyric-retention.js';
import {reviewedWordTimingFor,reviewedWordTimingMarker,matchesReviewedWordTiming} from './utils/reviewed-word-timing.js';
import {lyricResponseLifetimeMs} from './utils/lyric-selection.js';
import {responseTimingRejectionReason,SOURCE_DURATION_OVERRUN} from './utils/timing-plausibility.js';

export const config={maxDuration:300,supportsResponseStreaming:true};
const actions={selected_source:['provider','itemID','query','expectedTextHash'],capabilities:[],pronunciation:['documentID','sourceHash','profileID'],explain:['documentID','sourceHash','translationID','sourceID','lower','upper','contractVersion','studyText','selection','explanationLanguage','contextTranslation','allowGeneration','readOnly','resumeOnly'],lyrics:['recording','refresh','lyric_sources_version'],annotations:['documentID','sourceHash','language','revisionID'],report_annotation:['documentID','sourceHash','language','revisionID','noteID','detail'],translate:['documentID','sourceHash','target','allowGeneration','resumeOnly','delivery','unlock'],explain_line:['documentID','sourceHash','contractVersion','studyText','manifest','explanationLanguage','contextTranslation','allowGeneration','readOnly','resumeOnly','nearby'],current:['documentID','sourceHash','revisionID','target','unlock'],status:['jobID'],report:['documentID','translationID','sourceID','category','detail'],
  starters:['languages'],starter_event:['shown','picked'],source_feedback:['documentID','sourceHash','shown','kept'],...preparedActions};
// A corrupt request pointer can be replaced under its own lookup lease. Never
// publish that head while a fresh source is being acquired.
function validStoredSpotifyDocument(value,recording) {
  try {publicDocument(value,recording);return true;}catch{return false;}
}
// The retained document's pointer evidence with this acquisition's dialect
// pair (the estimate and the provider evidence it was derived from), kept
// only while the pair applies to the retained document itself (same source,
// analysed text and lines); otherwise the estimate is withdrawn.
function withProviderDialectEvidence(doc,incoming) {
  const {providerDialect,providerEvidence,...rest}=doc.requestEvidence??{};
  if(incoming?.providerDialect===undefined)return rest;
  const pair={providerDialect:incoming.providerDialect,...(incoming.providerEvidence!==undefined?{providerEvidence:incoming.providerEvidence}:{})};
  return validProviderDialectPair(pair,doc.response)?{...rest,...pair}:rest;
}
export function lyricLoader(handler=createMusicRomanizeService()) {
  return async (recording,{refresh=false,delivery,sourceVersion=2}={})=> {
    const result={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',...(delivery?{lyricDelivery:delivery}:{}),body:{...(isSpotifyRecording(recording)?{recording}:recording),options:{tone_style:'marks',separator:' ',case:'lower',lyric_sources_version:sourceVersion,...(refresh?{refresh:true}:{})}}},result);
    if(result.code!==200) throw new LibraryError(result.body?.code??'lyrics_unavailable',result.code);
    return result.body;
  };
}
export function createSongLibraryService({store,loadLyrics=lyricLoader(),generateFn=generate,explainFn=generateExplanation,lineFn=generateLine,apiKey=process.env.OPENAI_API_KEY,
  selectionRevision=SELECTION_REVISION,waitUntilFn=waitUntil,logger=console,languagePolicy=null,pronunciationFn=annotationFor,pronunciationProfiles=enabledProfiles,
  lyricSourceNeedsRefreshFn=lyricSourceNeedsRefresh,loadSelectedSource=createLyricSourceLoader(),selectedSourceTimeoutMs=6000,
  preparedStore,annotationFactory=contextAnnotationService,readingFactory=generatedReadingService,verifiedTerritory=async()=>null,preparedReader,
  translationAccess=(store,userID,documentID,options)=>admitLibraryTranslation(store.db,userID,documentID,options),randomIndex,proFast=false}={}) {
  const getStore=()=>store??new SongLibraryStore(database());
  const execute=(db,id,doc,observer=null)=>executeTranslationJob(db,id,{apiKey,generateFn,doc,observer});
  return withLyricsDelivery(async(req,res)=> {
    const started=performance.now(),timings=[];
    let lyricCache;
    const measure=async(name,work)=>{const start=performance.now();try{return await work();}finally{timings.push(`${name};dur=${(performance.now()-start).toFixed(1)}`);}};
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','private, no-store');
    const send=(status,body)=>{
      res.setHeader('Server-Timing',[...timings,`total;dur=${(performance.now()-started).toFixed(1)}`].join(', '));
      if(lyricCache)res.setHeader('X-Lyrics-Cache',lyricCache);
      return res.status(status).json({version:1,...body});
    };
    if(req.method!=='POST') {res.setHeader('Allow','POST');return send(405,{code:'method_not_allowed'});}
    try {
      const input=req.body;
      if(!input||Array.isArray(input)||typeof input!=='object'||Buffer.byteLength(JSON.stringify(input))>8192||
        !Object.hasOwn(actions,input.action)||Object.keys(input).some(k=>k!=='action'&&!actions[input.action].includes(k))) throw new LibraryError('invalid_request',400);
      const db=getStore(),user=req.lyricaUser;if(!user)throw new LibraryError('unauthorized',401);
      if(input.allowGeneration!==undefined&&input.allowGeneration!==true&&input.allowGeneration!=='true')throw new LibraryError('invalid_request',400);
      if(input.readOnly!==undefined&&input.readOnly!==true)throw new LibraryError('invalid_request',400);
      if(input.resumeOnly!==undefined&&input.resumeOnly!==true&&input.resumeOnly!=='true')throw new LibraryError('invalid_request',400);
      if(input.allowGeneration&&(input.readOnly||input.resumeOnly)||input.readOnly&&input.resumeOnly)throw new LibraryError('invalid_request',400);
      const checkAccess=async doc=>{if(doc.selectedSourceCapsule||doc.selectedSource)await db.assertDocumentAccess(user.id,doc);};
      const generationCurrent=doc=>db.isGenerationDocumentCurrent?db.isGenerationDocumentCurrent(doc,selectionRevision):db.isCurrentDocument(doc.id,selectionRevision);
      if(Object.hasOwn(preparedActions,input.action))return send(200,await readPreparedContent(input,{store:preparedStore??new PreparedEditionStore(db.db),territory:await verifiedTerritory(user),read:preparedReader??sharedPreparedReader()}));
      const policy=languagePolicy??environmentLanguagePolicy();
      if(input.action==='annotations'||input.action==='report_annotation') {
        if(typeof input.documentID!=='string'||!/^[a-f0-9]{64}$/.test(input.documentID)||
          typeof input.sourceHash!=='string'||typeof input.language!=='string'||
          (input.revisionID!==undefined&&(typeof input.revisionID!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.revisionID))))
          throw new LibraryError('invalid_request',400);
        const language=canonicalTarget(input.language);
        const doc=await db.document(input.documentID);
        if(!doc)throw new LibraryError('document_not_found',404);
        await checkAccess(doc);
        if(doc.sourceHash!==input.sourceHash)throw new LibraryError('source_changed',409);
        if(input.action==='report_annotation') {
          const report=await reportAnnotation(db.db,user.id,doc,language,input.revisionID,input.noteID,input.detail);
          return send(200,{report:{id:report.id,status:'pending'}});
        }
        const context=annotationFactory(db,{apiKey,selectionRevision,logger});
        const {result,dispatch}=await context.request(doc,language,user.id,input.revisionID);
        if(dispatch)waitUntilFn(context.run(dispatch,doc).catch(()=>logger.error('context_annotation_worker_unavailable')));
        const pending=result.state==='queued'||result.state==='running';
        if(pending)res.setHeader('Retry-After','5');
        return send(pending?202:200,{annotationResult:{documentID:doc.id,sourceHash:doc.sourceHash,language,...result}});
      }
      if(input.delivery!==undefined&&input.delivery!=='progressive-v1')throw new LibraryError('invalid_request',400);
      const launch=async(job,doc,target)=>{
        // Draft lines are translation content: stream them only to accounts that may read it.
        if(input.delivery!=='progressive-v1'||await translationAccess(db,user.id,doc.id,{unlock:false})!=='open'){
          waitUntilFn(execute(db,job.id,doc).catch(()=>logger.error('translation_worker_storage_failure',{jobID:job.id})));return false;
        }
        const observer=translationDelivery(res,doc,target,job);
        const work=(async()=>{
          try{
            const result=await execute(db,job.id,doc,observer);
            if(!result?.claimed)return;
            const saved=result.state==='ready'?await db.translation(doc.id,target):null;
            if(saved)observer.complete(publicTranslation(saved,doc));else observer.failed(result.code??'review_required');
          }catch{observer.failed('store_unavailable');}
          finally{observer.end();}
        })();
        waitUntilFn(work);await work;return observer.started;
      };
      if(input.action==='selected_source') {
        const {action,...fields}=input,request=selectedSourceRequest(fields);
        let candidate;
        try {candidate=await measure('selected_lookup',()=>withDeadline(signal=>loadSelectedSource(request,signal),selectedSourceTimeoutMs,req.lyricDelivery?.signal));}
        catch {throw new LibraryError('provider_unavailable',502);}
        if(!candidate)throw new LibraryError('lyrics_absent',404);
        const value=await makeSelectedDocument(candidate,request);
        req.lyricDelivery?.signal.throwIfAborted();
        const doc=await db.saveSelectedDocument(value,user.id);
        return send(200,{state:'ready',document:publicDocument(doc)});
      }
      if(input.action==='capabilities')return send(200,{capabilities:{...capabilities(policy),translationDelivery:['progressive-v1'],contextAnnotations:{enabled:annotationFactory(db,{apiKey,selectionRevision,logger}).enabled,languages:Object.keys(TARGETS)},lineHelp:{contractVersion:1,recipe:LINE_RECIPE,maxSelections:32,languages:Object.keys(TARGETS)},pronunciation:{contractVersion:1,profiles:pronunciationProfiles()}}});
      // The whole pool per requested language in a fresh order; nothing is written.
      if(input.action==='starters')return send(200,{starters:starterSongs(input.languages,randomIndex)});
      // Two running totals per song; nothing about the caller is stored.
      if(input.action==='starter_event') {await recordStarterEvent(db.db,starterEvent(input));return send(200,{state:'recorded'});}
      // Three running totals per automatic document; nothing about the caller is stored.
      if(input.action==='source_feedback') {
        const event=sourceFeedbackEvent(input);
        feedbackDocument(await db.document(event.documentID),event);
        await recordSourceFeedback(db.db,event);return send(200,{state:'recorded'});
      }
      if(input.action==='pronunciation') {
        if(typeof input.documentID!=='string'||!/^[a-f0-9]{64}$/.test(input.documentID)||typeof input.sourceHash!=='string'||typeof input.profileID!=='string')throw new LibraryError('invalid_request',400);
        const doc=await db.document(input.documentID);if(!doc)throw new LibraryError('document_not_found',404);
        await checkAccess(doc);
        if(doc.sourceHash!==input.sourceHash)throw new LibraryError('source_changed');
        const key=pronunciationKey(doc,input.profileID);
        // A disabled profile remains cached offline; no new server work is admitted.
        const profile=pronunciationProfiles().find(p=>p.id===input.profileID);
        if(!profile)throw new LibraryError('unsupported_pronunciation_profile',422);
        if(profile.generated) {
          // Written by a model once per source and shared; the first reader's request starts it.
          const readings=readingFactory(db,{apiKey,selectionRevision,logger});
          const {result,dispatch}=await readings.request(doc,profile);
          if(dispatch)waitUntilFn(readings.run(dispatch,doc,profile).catch(()=>logger.error('generated_reading_worker_unavailable')));
          if(result.state==='running')res.setHeader('Retry-After','5');
          return send(result.state==='running'?202:200,result);
        }
        let row=(await db.db.query('SELECT annotation FROM pronunciation_aids WHERE id=$1',[key])).rows[0];
        if(!row){
          const value=await pronunciationFn(doc,input.profileID);
          if(value.id!==key||value.documentID!==doc.id||value.sourceHash!==doc.sourceHash)throw new LibraryError('invalid_pronunciation_result',502);
          await db.db.query(`INSERT INTO pronunciation_aids(id,document_id,source_hash,profile_id,profile_version,engine_version,annotation)
            VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,[key,doc.id,doc.sourceHash,value.profile.id,value.profile.version,value.profile.engineVersion,JSON.stringify(value)]);
          row=(await db.db.query('SELECT annotation FROM pronunciation_aids WHERE id=$1',[key])).rows[0];
        }
        return send(200,{state:'ready',pronunciation:row.annotation});
      }
      if(input.action==='lyrics') {
        if(input.refresh!==undefined && input.refresh!==true && input.refresh!=='true') throw new LibraryError('invalid_request',400);
        const recording=recordingRequest(input.recording),spotify=isSpotifyRecording(recording);
        const sourceVersion=input.lyric_sources_version??2;
        if(input.lyric_sources_version!==undefined&&(!spotify||![1,2,3].includes(input.lyric_sources_version)))throw new LibraryError('invalid_request',400);
        const key=lyricRequestKey(recording,sourceVersion),explicit=Boolean(input.refresh);
        const playbackDuration=isSpotifyRecording(recording)?recording.metadata.duration_ms/1000:recording.duration;
        const legacyKey=requestKey(recording);
        const readDocument=async()=>await db.documentForRequest(key,selectionRevision)
          ??(legacyKey===key?null:await db.documentForRequest(legacyKey,selectionRevision));
        const exactRequest=Boolean(reviewedWordTimingFor(recording));
        const checked=new WeakMap();
        const validStored=value=>{
          if(!checked.has(value))checked.set(value,validStoredSpotifyDocument(value,recording));
          return checked.get(value);
        };
        const invalid=value=>spotify&&(!permitsSpotifyTiming(value.response,recording,sourceVersion)
          ||!validStored(value))||lyricSourceNeedsRefreshFn(value.response,recording)
          ||(reviewedWordTimingMarker(value.response)&&!matchesReviewedWordTiming(value.response,recording));
        const hasOverrunningTiming=value=>responseTimingRejectionReason(value.response,playbackDuration)===SOURCE_DURATION_OVERRUN;
        const publishStored=value=>{
          if(!value||explicit||invalid(value)||!req.lyricDelivery||missingSpotifyTimingDefault(recording,value.response,sourceVersion))return;
          const readable=structuredClone(publicDocument(value,recording).response);
          if(value.sourceCapsule)readable.recordingBinding=spotifyBinding(recording,value.sourceCapsule,selectionRevision,value.response);
          req.lyricDelivery.publish(readable,{cache:'LIBRARY',serverTiming:timings.join(', ')});
        };
        let doc=await measure('document_read',readDocument);
        lyricCache='LIBRARY';
        publishStored(doc);
        const stale=value=>!value || invalid(value)||missingSpotifyTimingDefault(recording,value.response,sourceVersion)
          || Date.now()-new Date(value.checkedAt??0).getTime()>lyricResponseLifetimeMs(value.response,playbackDuration);
        if(explicit || stale(doc)) {
          lyricCache='MISS';
          const owner=await db.claimLookup(key,selectionRevision);
          if(!owner) {res.setHeader('Retry-After','2');return send(202,{state:'loading_lyrics'});}
          try {
            doc=await readDocument();
            // Binding also installs a request pointer. Serialize it with any
            // refresh that might have observed an empty pointer.
            if(!doc&&!explicit&&!exactRequest&&!isSpotifyRecording(recording)&&db.bindRecordingHead){
              doc=await measure('recording_bind',()=>db.bindRecordingHead(recording,key,selectionRevision,owner));
              publishStored(doc);
            }
            if(explicit || stale(doc)) {
              // First acquisition may reuse the current selection policy's
              // already-verified provider cache. Existing stale documents and
              // explicit reloads still demand a new source check.
              const response=await measure('lyrics_lookup',()=>loadLyrics(recording,{refresh:explicit||Boolean(doc),delivery:req.lyricDelivery,sourceVersion}));
              let candidate;
              try {
                if(spotify&&!permitsSpotifyTiming(response,recording,sourceVersion))throw new LibraryError('recording_mismatch');
                candidate=makeDocument(recording,response,selectionRevision);
              } catch(error) {
                const primary=corroborationPrimaryResponse(response);
                if(!primary)throw error;
                candidate=makeDocument(recording,primary,selectionRevision);
              }
              req.lyricDelivery?.signal.throwIfAborted();
              // Preserve valid line/word timing on a worse fallback. Equal
              // quality may replace the edition; rejected old sources cannot win.
              const keep=doc&&!invalid(doc)
                &&shouldRetainLyricDocument(doc,candidate,recording);
              const isolated=exactRequest||(!isSpotifyRecording(recording)
                &&(hasHanLyricText(doc?.response)||hasHanLyricText(candidate.response)));
              const rejectedTimingID=doc&&!isSpotifyRecording(recording)&&hasOverrunningTiming(doc)?doc.id:null;
              // A retained same-document edition takes this acquisition's dialect
              // estimate, so a refresh can add or withdraw it.
              const selected=keep?(doc.id===candidate.id&&spotify?{...doc,requestEvidence:withProviderDialectEvidence(doc,candidate.requestEvidence)}:doc):candidate;
              // An inconclusive refresh must never renew a donor's verification or head age.
              const reusedProof=doc?.response.metadata.lyric_timing?.corroboration && selected.id===doc.id
                &&selected.response.metadata.corroboration_verified_at_ms===doc.response.metadata.corroboration_verified_at_ms;
              // A damaged payload is restored only from this acquisition's
              // candidate, never from a stored document as served (whose
              // response carries its pointer's evidence pair).
              const restorePayload=spotify&&selected===candidate&&doc?.id===candidate.id&&!validStored(doc);
              const dialectChanged=spotify&&doc?.id===selected.id
                &&!sameProviderDialectPair(doc.requestEvidence,selected.requestEvidence);
              if(!reusedProof||restorePayload)doc=await measure('document_save',()=>db.saveDocument({...selected,requestKey:spotify?legacyKey:key},{
                replaceID:doc?.id,rejectedTimingID,lookupOwner:owner,exactRequest:isolated,spotifySourceVersion:sourceVersion,restorePayload,legacyRequestKey:key===legacyKey?null:legacyKey,
              }));
              // A refresh that reused its proof saves nothing else, but the
              // dialect estimate it added or withdrew still reaches the
              // pointer, without renewing the pointer's age.
              else if(dialectChanged)doc=await measure('document_save',()=>db.saveProviderDialect({...selected,requestKey:legacyKey},{
                lookupOwner:owner,spotifySourceVersion:sourceVersion}));
              // If the save encountered a different pointer, apply the same
              // stale-source checks used when reading it from the library.
              if(!doc||hasOverrunningTiming(doc)||(doc.id!==selected.id&&invalid(doc)))throw new LibraryError('recording_mismatch');
            } else lyricCache='LIBRARY';
          } catch(error) {
            if(explicit)throw error;
            if(sourceVersion===3&&doc&&invalid(doc)) {
              const plain=await db.documentForRequest(legacyKey,selectionRevision);
              if(plain&&!plain.response.metadata.lyric_timing?.corroboration&&!invalid(plain))doc=plain;
            }
            if(!doc||invalid(doc))throw error;
            return send(200,{state:'ready',document:publicDocument(doc,recording),refreshError:error.code??'lyrics_unavailable'});
          } finally {await db.releaseLookup(key,selectionRevision,owner);}
        }
        return send(200,{state:'ready',document:publicDocument(doc,recording)});
      }
      if(input.action==='translate'||input.action==='current') {
        if(typeof input.documentID!=='string'||!/^[a-f0-9]{64}$/.test(input.documentID)||typeof input.sourceHash!=='string') throw new LibraryError('invalid_request',400);
        const doc=await db.document(input.documentID);if(!doc)throw new LibraryError('document_not_found',404);
        await checkAccess(doc);
        if(doc.sourceHash!==input.sourceHash)throw new LibraryError('source_changed');
        const target=canonicalTarget(input.target);
        if(input.unlock!==undefined&&input.unlock!==true&&input.unlock!=='true')throw new LibraryError('invalid_request',400);
        const saved=await db.translation(doc.id,target);
        // Reading a shared translation is free for members. A free account opens
        // a new song only through an explicit unlock; reopening it stays free.
        const readable=async()=>await translationAccess(db,user.id,doc.id,{unlock:!!input.unlock})==='open';
        const locked=()=>send(200,{state:'locked',target,documentID:doc.id,sourceHash:doc.sourceHash});
        // Revision checks never reserve money, queue generation, or require an OpenAI key.
        if(input.action==='current') {
          if(input.revisionID!==undefined&&(typeof input.revisionID!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.revisionID)))
            throw new LibraryError('invalid_request',400);
          if(!saved) {
            const job=await db.existingTranslationJob(doc,target);
            return send(200,job?{state:job.state,job}:{state:'missing',target,documentID:doc.id,sourceHash:doc.sourceHash});
          }
          if(saved.id===input.revisionID)return send(200,{state:'unchanged',revisionID:saved.id,target,documentID:doc.id,sourceHash:doc.sourceHash});
          if(!await readable())return locked();
          return send(200,{state:'ready',translation:publicTranslation(saved,doc)});
        }
        if(saved)return await readable()?send(200,{state:'ready',translation:publicTranslation(saved,doc)}):locked();
        const existing=await db.existingTranslationJob(doc,target);
        if(existing) {
          if(existing.state==='queued') {
            if(!apiKey)throw new LibraryError('generation_not_configured',503);
            if(await launch(existing,doc,target))return;
          }
          if(['failed','unknown'].includes(existing.state))return send(409,{state:existing.state,job:existing,code:existing.errorCode??'review_required'});
          res.setHeader('Retry-After','3');return send(202,{state:'preparing',job:existing});
        }
        // Recover an ambiguous response without ever creating a new allowance
        // reservation. A missing request needs a fresh, explicit Generate tap.
        if(input.resumeOnly)return send(200,{state:'missing'});
        // Old immutable sources remain readable, but must refresh before any
        // new model input can include their embedded production credits.
        if(hasEmbeddedLyricCredits(doc.response)||!await generationCurrent(doc))throw new LibraryError('source_revision_superseded');
        if(doc.selectedSourceCapsule&&!input.allowGeneration)throw new LibraryError('generation_required');
        if(!apiKey)throw new LibraryError('generation_not_configured',503);
        requireDirection(policy,'translation',doc.response.song.language,target);
        const body=requestBody(doc,target);
        const result=await db.reserve({userID:user.id,documentID:doc.id,target,recipe:translationRecipe(target),reservedMicros:reservationMicros(body),generationRequest:body,allowGeneration:!!input.allowGeneration,
          fast:proFast&&req.headers?.['x-lyrica-translation-speed']==='fast'});
        if(result.kind==='ready')return await readable()?send(200,{state:'ready',translation:publicTranslation(result.translation,doc)}):locked();
        if(result.job.state==='queued'&&await launch(result.job,doc,target))return;
        if(result.kind==='unknown'||result.kind==='failed')return send(409,{state:result.kind,job:result.job,code:result.job.errorCode??'review_required'});
        res.setHeader('Retry-After','3');return send(202,{state:'preparing',job:result.job});
      }
      if(input.action==='explain'||input.action==='explain_line') {
        const batch=input.action==='explain_line',v2=batch||input.contractVersion===2;
        if((batch&&input.contractVersion!==1)||(input.contractVersion!==undefined&&input.contractVersion!==1&&!v2)||(v2&&typeof input.explanationLanguage!=='string'))throw new LibraryError('invalid_request',400);
        const allowed=(batch?['action',...actions.explain_line]:v2?['action','documentID','sourceHash','contractVersion','studyText','selection','explanationLanguage','contextTranslation']:
          ['action','documentID','sourceHash','translationID','sourceID','lower','upper','contractVersion']).concat(['allowGeneration','readOnly','resumeOnly']);
        if(Object.keys(input).some(k=>!allowed.includes(k))||typeof input.documentID!=='string'||!/^[a-f0-9]{64}$/.test(input.documentID)||typeof input.sourceHash!=='string')throw new LibraryError('invalid_request',400);
        // Prepare nearby lines: one batch identity, charged once for its declared size (2-5).
        if(input.nearby!==undefined&&(!validBatch(input.nearby)||input.studyText?.layer!=='original'))throw new LibraryError('invalid_request',400);
        const doc=await db.document(input.documentID);if(!doc)throw new LibraryError('document_not_found',404);
        await checkAccess(doc);
        if(doc.sourceHash!==input.sourceHash)throw new LibraryError('source_changed');
        const language=canonicalTarget(v2?input.explanationLanguage:'en');
        let saved=null;
        if(!v2) {
          if(typeof input.translationID!=='string')throw new LibraryError('invalid_request',400);
          saved=await db.translation(doc.id,'en');
          if(!saved||saved.id!==input.translationID)throw new LibraryError('translation_revision_superseded');
        } else {
          if(!input.studyText||!['original','translation'].includes(input.studyText.layer))throw new LibraryError('invalid_selection',400);
          const translated=input.studyText.layer==='translation';
          if(translated&&input.contextTranslation!==undefined)throw new LibraryError('invalid_request',400);
          const context=translated?input.studyText:input.contextTranslation;
          if(context!==undefined) {
            if(!context||typeof context!=='object'||Array.isArray(context)||typeof context.target!=='string'||typeof context.revisionID!=='string'||
              (!translated&&Object.keys(context).sort().join()!=='revisionID,target'))throw new LibraryError('invalid_request',400);
            saved=await db.translation(doc.id,canonicalTarget(context.target));
            if(!saved||saved.id!==context.revisionID)throw new LibraryError('translation_revision_superseded');
          }
        }
        const selections=batch?lineSelections(doc,input,saved):null;
        const selection=batch?selections[0]:v2?selectionV2(doc,input,saved):selectionFor(doc,input);
        const key=batch?lineKey(doc,saved,selections,language):explanationKey(doc,saved,selection,language),recipe=batch?LINE_RECIPE:explanationRecipe(selection,language);
        const serialize=row=>batch?{batch:publicLine(row,doc,saved,selections)}:{explanation:publicExplanation(row)};
        const prior=await existingExplanation(db.db,key);
        if(prior?.state==='ready')return send(200,{state:'ready',...serialize(prior)});
        if(['failed','unknown'].includes(prior?.state))return send(409,{state:prior.state,code:prior.error_code??'review_required'});
        if(input.readOnly)return send(200,prior?{state:'preparing',phase:prior.state}:{state:'missing'});
        if(input.resumeOnly&&!prior)return send(200,{state:'missing'});
        let row=prior;
        if(!row) {
          requireDirection(policy,'explanation',selection.studyText?.layer==='translation'?saved.target:doc.response.song.language,language);
          if(hasEmbeddedLyricCredits(doc.response)||!await generationCurrent(doc))throw new LibraryError('source_revision_superseded');
          if(doc.selectedSourceCapsule&&!input.allowGeneration)throw new LibraryError('generation_required');
          if(!apiKey)throw new LibraryError('generation_not_configured',503);
          const body=batch?lineBody(doc,saved,selections,{language}):explanationBody(doc,saved,selection,language);
          row=(await reserveExplanation(db.db,{key,doc,translation:saved,selection,recipe,userID:user.id,explanationLanguage:language,
            generationRequest:body,amount:reservationMicros(body),allowGeneration:!!input.allowGeneration,use:batch?'line':'explanation',batch:input.nearby??null})).row;
        }
        if(row.state==='ready')return send(200,{state:'ready',...serialize(row)});
        if(['failed','unknown'].includes(row.state))throw new LibraryError(row.error_code??'review_required');
        if(row.state==='queued'&&!apiKey)throw new LibraryError('generation_not_configured',503);
        if(row.state==='queued')waitUntilFn((async()=>{
          if(!await claimExplanation(db.db,row.id))return;
          let result;
          try {
            if(batch&&!row.generation_request)throw new LibraryError('generation_configuration_unavailable');
            result=await (batch?lineFn:explainFn)(doc,saved,batch?selections:selection,{apiKey,explanationLanguage:row.explanation_language,
              generationRequest:row.generation_request??explanationBody(doc,saved,selection,'en',{model:LEGACY_MODEL})});
          }catch(error) {
            result={actualMicros:error.actualMicros??null,response:error.providerResponse??null,errorCode:error.code??'worker_interrupted'};
          }
          await finishExplanation(db.db,row.id,result);
        })().catch(()=>logger.error('study_worker_storage_failure',{jobID:row.id})));
        res.setHeader('Retry-After','3');return send(202,{state:'preparing',phase:row.state});
      }
      if(input.action==='status') {
        if(typeof input.jobID!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.jobID))throw new LibraryError('invalid_request',400);
        if(db.jobDocumentID){
          const id=await db.jobDocumentID(input.jobID);
          if(id){const source=await db.document(id);if(!source)throw new LibraryError('document_not_found',404);await checkAccess(source);}
        }
        const job=await db.job(input.jobID);if(!job)throw new LibraryError('job_not_found',404);
        const saved=job.state==='ready'?await db.translation(job.documentID,job.target):null;
        const doc=saved?await db.document(job.documentID):null;
        if(saved&&!doc)throw new LibraryError('document_not_found',404);
        if(saved&&await translationAccess(db,user.id,doc.id,{unlock:false})!=='open')
          return send(200,{state:'locked',job,target:job.target,documentID:doc.id,sourceHash:doc.sourceHash});
        return send(200,{state:job.state,job,...(saved?{translation:publicTranslation(saved,doc)}:{})});
      }
      if(typeof input.documentID==='string'){const source=await db.document(input.documentID);if(source)await checkAccess(source);}
      const report=await db.report({userID:user.id,documentID:input.documentID,translationID:input.translationID,
        sourceID:input.sourceID,category:input.category,detail:input.detail});
      // v1 acknowledges receipt with "pending" even when a duplicate report has since been
      // assessed. Its durable disposition remains unchanged and is visible to the dashboard.
      return send(200,{report:{id:report.id,status:'pending'}});
    } catch(error) {
      const known=error instanceof LibraryError;const status=known?error.status:503;
      if(!known)logger.error('song_library_store_unavailable');
      if(status===429)res.setHeader('Retry-After','60');
      return send(status,{code:known?error.code:'store_unavailable'});
    }
  },{library:true,waitUntilFn});
}
export function createSongLibraryHandler(dependencies={}) {
  return withAppAuth(createSongLibraryService(dependencies),{...dependencies,libraryStore:dependencies.store,route:'library'});
}
export default createSongLibraryHandler({proFast:FAST_TRANSLATIONS});
