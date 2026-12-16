import {recoverMissingRecording} from './missing-recording.js';
import {parseRecordingTitle,normalizeRecordingText} from './recording-title.js';
import {compareReleases} from './compared-release.js';
import {configuredAppleCatalog} from './apple-catalog.js';
import {createCatalogArtistResolver,catalogUpgrade,recoverCatalogTiming,canCheckCatalogArtist,catalogDuet,featuredSearchHint} from './catalog-artist.js';
import {COMPARED_RELEASE_POLICY,hasCompilationCaption,spotifyArtistLink} from './artist-alias-recovery.js';
import {withLyricsDelivery} from './lyrics-delivery.js';
import {logLookup} from './lookup-diagnostics.js';
import {NETEASE_ACQUISITION_CACHE_CAPABILITY} from './netease-yrc.js';
import {attachVocalTiming,stripVocalTiming,omitOversizedLanguageEvidence} from './vocal-timing.js';
import {validCorroboratedTiming,primaryLineRevision} from './corroborated-word-timing.js';
import {permitsSpotifyTiming,validCorroboratedResponse,remainingCorroborationMs,canRetainCorroboratedResponse,rememberCorroborationPrimary,corroborationPrimaryResponse} from './spotify-corroboration-cache.js';
import {createVerifiedContextCache} from './verified-lyric-context.js';
import {BILINGUAL_ARTIST_POLICY} from './bilingual-artist-policy.js';
import {hintedRecording} from './source-hint.js';
import {randomUUID} from 'node:crypto';
import {createRedisFromEnv} from './redis-client.js';
import {getAvailableAPIs} from '../music-apis/index.js';
import {detectLanguage,getDefaultRomanizationSystem} from './language-detection.js';
import {getProcessor} from '../processors/index.js';
import {formatMusicResponse} from './response-formatter.js';
import {getCached,setLyricsCached,cacheUnavailable,suspendCache} from './cache.js';
import {withDeadline} from './fetch-json.js';
import {recordingScore,findRecording,RecordingMismatchError} from './recording-match.js';
import {cleanLyrics,hasUsableLyrics} from './lyric-quality.js';
import {chooseMeasuredLyricCandidate as chooseLyricCandidate,timingQuality,needsTimingDiscovery,lyricResponseLifetimeMs,VOCAL_SELECTION_CAPABILITY} from './lyric-selection.js';
import {isLatinScriptFallback} from './lyric-script.js';
import {hedgedLookup} from './hedged-lookup.js';
import {needsCompletenessDiscovery} from './lyric-completeness.js';
import {isRejectedRecordingLyrics} from './rejected-lyrics.js';
import {qualifyLyricTiming,responseTimingNeedsRefresh} from './timing-plausibility.js';
import {analyzeLyricLanguage} from './lyric-language.js';
import {providerLanguageSource,PROVIDER_LANGUAGE_EVIDENCE_VERSION} from './provider-language-evidence.js';
import {resolveProviderDialect,withProviderDialect,PROVIDER_DIALECT_VERSION} from './provider-dialect.js';
import {LYRIC_SELECTION_REVISION,LYRIC_NORMALIZATION_VERSION,hasEmbeddedLyricCredits,publicRawLyrics} from './lyric-annotations.js';
import {BoundedCache} from './bounded-cache.js';
import {waitUntil} from '@vercel/functions';
import {LibraryError} from './song-library/store.js';
import {NETEASE_TITLE_CAPABILITY} from './netease-title-evidence.js';
import {createArtistIdentityResolver,ARTIST_IDENTITY_CAPABILITY} from './artist-identities.js';
import {requestArtistIdentities} from './request-artist-identities.js';
import {createArtistDiscoveryResolver,ARTIST_DISCOVERY_CAPABILITY,artistDiscoveryNames} from './artist-discovery.js';
import {SPOTIFY_REVIEWED_SOURCE_CAPABILITY,reviewedSpotifySourceID,spotifyTimingDefault,applySpotifyTimingDefault} from './spotify-reviewed-source.js';
import {missingSpotifyTimingDefault,spotifyRecording,spotifyRequestHash,spotifySearchRequest,independentProvider,sourceCapsule,spotifyBinding,verifySpotifyBinding,attachSpotifyMatchEvidence,validSpotifyCandidate,bilingualArtistBinding} from './song-library/spotify-recording.js';

// The same independent provider path serves durable acquisition and readable
// fallback. Catalog names guide discovery; independent sources still qualify
// against the original Spotify request and never borrow Apple lyric documents.
export function createSpotifyLyricsService(dependencies={}) {
  const {redis=createRedisFromEnv(),getAvailableAPIsFn=getAvailableAPIs,detectLanguageFn=detectLanguage,
    getDefaultRomanizationSystemFn=getDefaultRomanizationSystem,getProcessorFn=getProcessor,formatMusicResponseFn=formatMusicResponse,
    getCachedFn=getCached,setCachedFn=setLyricsCached,providerTimeoutMs=6000,cacheTimeoutMs=300,hedgeDelayMs=350,untimedGraceMs=2500,wordTimingGraceMs=providerTimeoutMs*2,
    rejectRecordingLyricsFn=isRejectedRecordingLyrics,analyzeLyricLanguageFn=analyzeLyricLanguage,waitUntilFn=waitUntil,logger=console,contextNow=Date.now,contextTTLms=21600000,sourceHintBudgetMs=800,neteaseSourceHintBudgetMs=2500,observeResponseKeyFn=null}=dependencies;
  const resolveArtistIdentities=dependencies.resolveArtistIdentitiesFn??createArtistIdentityResolver({redis,getFn:getCachedFn,setFn:setCachedFn,now:contextNow,cacheTimeoutMs});
  const resolveCatalogArtist=dependencies.resolveCatalogArtistFn??createCatalogArtistResolver({catalog:configuredAppleCatalog()});
  const resolveArtistDiscovery=dependencies.resolveArtistDiscoveryFn??createArtistDiscoveryResolver({redis,getFn:getCachedFn,setFn:setCachedFn,now:contextNow,cacheTimeoutMs});
  const contexts=createVerifiedContextCache({redis,getFn:dependencies.getContextFn??getCachedFn,setFn:dependencies.setContextFn??setCachedFn,waitUntilFn,now:contextNow,ttlMs:contextTTLms,cacheTimeoutMs,policy:{response:'spotify-3',selection:LYRIC_SELECTION_REVISION,normalization:LYRIC_NORMALIZATION_VERSION,sourceNames:NETEASE_TITLE_CAPABILITY,providerCapability:NETEASE_ACQUISITION_CACHE_CAPABILITY,bilingualArtist:BILINGUAL_ARTIST_POLICY,reviewedSources:SPOTIFY_REVIEWED_SOURCE_CAPABILITY,vocalSelection:VOCAL_SELECTION_CAPABILITY,languageEvidence:PROVIDER_LANGUAGE_EVIDENCE_VERSION}});
  const cache=new BoundedCache(),inflight=new Map();let latestStart=0;
  // A prior verified solo recording can suggest a spelling on this worker.
  // Never persist a cross-track permission or learn from caller labels.
  const nativeNames=new BoundedCache({limit:256,ttlMs:contextTTLms,now:contextNow});
  const validCached=(entry,r,sourceVersion)=>{
    const response=entry?.response,candidate=entry?.candidate;
    try {
      if(!candidate||String(candidate.id)!==String(response?.song?.id)||recordingScore(candidate,spotifySearchRequest(r))<0)return false;
      if(missingSpotifyTimingDefault(r,response,sourceVersion)||!validSpotifyCandidate(candidate,r,response))return false;
      if(candidate.source==='kugou'&&candidate.artistAliasEvidence?.policy!==COMPARED_RELEASE_POLICY)return false;
      if(candidate.neteaseTitleEvidence&&candidate.source!=='netease')return false;
      if(candidate.qqLanguageMarkerEvidence&&(candidate.source!=='qq'||independentProvider(response.metadata?.source)!=='qq'
        ||candidate.title!==response.song?.title?.original))return false;
      if((candidate.neteaseTitleEvidence||candidate.artistAliasEvidence)&&(!['netease','qq','lrclib','kugou'].includes(candidate.source)||independentProvider(response.metadata?.source)!==candidate.source
        ||candidate.title!==response.song?.title?.original||candidate.artist!==response.song?.artist?.original))return false;
      if(rejectRecordingLyricsFn(response.lines.map(l=>({text:l.original})),spotifySearchRequest(r)))return false;
      if(hasEmbeddedLyricCredits(response,spotifySearchRequest(r)))return false;
      if(responseTimingNeedsRefresh(response,r.metadata.duration_ms/1000))return false;
      if(sourceVersion!==3&&(response.metadata?.corroboration_check!==undefined||response.metadata?.corroboration_verified_at_ms!==undefined))return false;
      if(!permitsSpotifyTiming(response,r,sourceVersion))return false;
      if(response.metadata.selection_revision!==LYRIC_SELECTION_REVISION||response.metadata.spotify_response_version!==1)return false;
      if(!Number.isFinite(Date.parse(response.metadata.timestamp))||Date.now()-Date.parse(response.metadata.timestamp)>=lyricResponseLifetimeMs(response))return false;
      verifySpotifyBinding(response.recordingBinding,r,sourceCapsule(response),LYRIC_SELECTION_REVISION,response);return true;
    }catch{return false;}
  };
  return withLyricsDelivery(async(req,res)=>{
    const started=performance.now(),requestID=randomUUID(),timings=[];
    const measure=async(name,work)=>{const start=performance.now();try{return await work();}finally{timings.push(`${name};dur=${(performance.now()-start).toFixed(1)}`);}};
    const validate=(name,work)=>{const start=performance.now();try{return work();}finally{timings.push(`${name};dur=${(performance.now()-start).toFixed(1)}`);}};
    const reply=(status,body)=>{
      res.setHeader('X-Request-ID',requestID);res.setHeader('Server-Timing',[...timings,`total;dur=${(performance.now()-started).toFixed(1)}`].join(', '));
      logger.info?.('spotify_lyrics_request',{requestID,status,reason:body.reason??body.code??'matched',duration_ms:Math.round(performance.now()-started)});
      return res.status(status).json(body);
    };
    try {
      const body=req.body,options=body?.options??{};
      if(!body||typeof body!=='object'||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>8192
        ||Object.keys(body).some(k=>!['recording','options'].includes(k))||!options||typeof options!=='object'||Array.isArray(options)
        ||Object.keys(options).some(k=>!['tone_style','separator','case','refresh','lyric_sources_version'].includes(k))
        ||('tone_style' in options&&options.tone_style!=='marks')||('separator' in options&&options.separator!==' ')
        ||('case' in options&&options.case!=='lower')||('refresh' in options&&typeof options.refresh!=='boolean')
        ||('lyric_sources_version' in options&&![1,2,3].includes(options.lyric_sources_version)))throw new LibraryError('invalid_recording',400);
      const r=spotifyRecording(body.recording),target=spotifySearchRequest(r),requestHash=spotifyRequestHash(r);
      // Only the explicitly capable client can decode a cross-release timing proof.
      const sourceVersion=options.lyric_sources_version??1;
      const link=spotifyArtistLink(target);
      const catalogEligible=!link&&canCheckCatalogArtist(target)&&!['qq','netease'].some(p=>reviewedSpotifySourceID(target,p));
      // Theme layout matching also applies to ID-only credits outside the
      // Latin-name catalog path. Leave unrelated answers and artist caches hot.
      const theme=target.creditedArtistIDs?.length===1&&parseRecordingTitle(target.title,{themeSuffix:true}).descriptions.length===1;
      const compilation=catalogEligible&&target.creditedArtistsComplete===false&&hasCompilationCaption(target.album);
      const key=`spotify:lyrics:v3:${requestHash}:${LYRIC_SELECTION_REVISION}:${NETEASE_ACQUISITION_CACHE_CAPABILITY}:${VOCAL_SELECTION_CAPABILITY}:${NETEASE_TITLE_CAPABILITY}:${BILINGUAL_ARTIST_POLICY}:${PROVIDER_LANGUAGE_EVIDENCE_VERSION}:${PROVIDER_DIALECT_VERSION}:${ARTIST_IDENTITY_CAPABILITY}:${ARTIST_DISCOVERY_CAPABILITY}:${SPOTIFY_REVIEWED_SOURCE_CAPABILITY}:sources-${sourceVersion}${link?':artist-link-1':catalogEligible?':catalog-artist-9':''}${theme?':qq-theme-1':''}${compilation?':compilation-1':''}`,workKey=key+(options.refresh?':refresh':'')+':owner:'+(req.lyricDelivery?.acquisitionID??'legacy');
      // diagnose-song reads this response's production cache entry by the same key.
      observeResponseKeyFn?.(key);
      const send=result=>{
        if(result.candidate) {
          attachSpotifyMatchEvidence(result.body,result.candidate);
          const primary=corroborationPrimaryResponse(result.body);
          if(primary)attachSpotifyMatchEvidence(primary,result.candidate);
        }
        res.setHeader('X-Lyrics-Cache',result.cache??'MISS');return reply(result.status,result.body);
      };
      const cached=!options.refresh&&cache.get(key);
      const readableCached=cached&&validate('cache_validation',()=>validCached(cached,r,sourceVersion));
      const uncertain=response=>sourceVersion===3&&response.metadata.corroboration_check==='inconclusive';
      const fromCache=(entry,layer)=>({status:200,body:entry.response,candidate:entry.candidate,cache:layer});
      if(readableCached&&!(uncertain(cached.response)&&redis&&!cacheUnavailable(redis)))return send(fromCache(cached,'MEMORY'));
      if(inflight.has(workKey))return send({...await inflight.get(workKey),cache:'COALESCED'});
      const acquisitionStartedAt=latestStart=Math.max(Date.now(),latestStart+0.001);
      const compute=async()=>{
        const readShared=()=>measure('cache_read',()=>withDeadline(()=>getCachedFn(redis,key),cacheTimeoutMs)).catch(error=>{suspendCache(redis,error);return null;});
        if(!options.refresh&&redis&&!cacheUnavailable(redis)) {
          const saved=await readShared();
          if(saved&&validate('cache_validation',()=>validCached(saved,r,sourceVersion))){cache.set(key,saved);return fromCache(saved,'REDIS');}
        }
        if(readableCached)return fromCache(cached,'MEMORY');
        const script=await detectLanguageFn(`${target.artist} ${target.title}`);
        const apis=getAvailableAPIsFn(script).filter(api=>independentProvider(api.name)&&(sourceVersion>=2||independentProvider(api.name)!=='qq'));
        const preferred=spotifyTimingDefault(target);
        const first=preferred&&apis.find(api=>independentProvider(api.name)===preferred.source.provider);
        const remaining=first?apis.filter(api=>api!==first):apis;
        const canHint=apis.some(api=>['LRCAPI','NeteaseAPI','QQMusicAPI'].includes(api.name)&&typeof api.getRecording==='function');
        const sourceContext=!canHint||(options.refresh&&!apis.some(api=>['NeteaseAPI','QQMusicAPI'].includes(api.name)&&typeof api.getRecording==='function'))?null:await measure('verified_context_read',()=>contexts.read(r,'spotify'));
        let verifiedContext=options.refresh?null:sourceContext;
        const hintContext=options.refresh&&sourceContext?{hints:sourceContext.hints.filter(h=>['NeteaseAPI','QQMusicAPI'].includes(h.provider))}:sourceContext;
        if(!apis.length)return {status:404,body:{code:'lyrics_absent'}};
        let mismatch=null,timedOut=false,unavailable=false;
        const deadline=Math.min(Date.now()+16000,req.lyricDelivery?.deadlineAtMS??Infinity),localizations=[];
        const identities=requestArtistIdentities((ids,options)=>measure('artist_identity_lookup',()=>resolveArtistIdentities(ids,options)),
          target.creditedArtistIDs,{signal:req.lyricDelivery?.signal,refresh:options.refresh===true});
        try {
        const artistSnapshots=async(options,discovery)=>{
          const snapshots=[...await identities.read(options),...(discovery?.identities??[])];
          return [...new Map(snapshots.map(v=>[v.fingerprint,v])).values()];
        };
        let discoveryWork;
        const discoverArtists=()=>{
          if(!discoveryWork) {
            const work=measure('artist_discovery',()=>withDeadline(async signal=>resolveArtistDiscovery(target,
              {identities:await identities.read({signal}),signal,refresh:options.refresh===true}),Math.max(1,Math.min(6200,deadline-Date.now())),req.lyricDelivery?.signal)).catch(()=>null);
            discoveryWork=req.lyricDelivery?.own?req.lyricDelivery.own(work):work;
          }
          return discoveryWork;
        };
        const onVerifiedArtistCredits=credits=>{
          if(!Array.isArray(credits?.names)||!Array.isArray(credits.aliases)||credits.names.length!==target.creditedArtistNames.length
            ||credits.aliases.length!==credits.names.length||credits.names.length>3
            ||[...credits.names,...credits.aliases].some(n=>typeof n!=='string'||!n.trim()||n.length>1024)
            ||recordingScore({...target,creditedArtistNames:credits.aliases},target)<0)return;
          const key=JSON.stringify(credits.names);
          if(!localizations.some(v=>v.key===key)&&localizations.length<1)localizations.push({...credits,key});
        };
        let duet=null,missingCredit,missingLinks=[];
        const artistKey=JSON.stringify([target.creditedArtistIDs?.[0],target.artist]);
        const timingContinuations=new WeakMap();
        const timingSearches=[];
        const qualifySheet=(api,label,song,raw)=>validate(`${label}_validation`,()=>{
          const lyrics=cleanLyrics(raw,{duration:song.duration,title:song.title,artist:song.artist,artists:song.creditedArtistNames});
          if(rejectRecordingLyricsFn(lyrics?.lines??[],target))throw new RecordingMismatchError('version_conflict');
          if(!hasUsableLyrics(lyrics,{duration:song.duration}))return null;
          const candidate=qualifyLyricTiming({song,lyrics,api,target});
          if(api!==first)return candidate;
          const adjusted=applySpotifyTimingDefault(candidate,preferred);
          return adjusted&&timingQuality(adjusted).usable&&!needsCompletenessDiscovery(adjusted)?adjusted:null;
        });
        const lookup=async(api,parentSignal,localization=null)=>{
          const label=api.name.replace(/[^a-zA-Z0-9_]/g,'');
          let hintCandidate=null,stage='discovery',deferred;
          try {
            const localized=localization?.catalogLink?{...target,artistSearchNames:[localization.catalogLink.nativeName],localizedCredit:localization.credit,onAlternateReleases:localization.onAlternateReleases}
              :localization?.discovery?{...target,artistSearchNames:localization.names,artistDiscovery:localization.discovery}
              :localization?{...target,artist:localization.names.join(' & '),creditedArtistNames:localization.names}:target;
            const searchTarget={...localized,...(target.creditedArtistIDs?{resolveArtistIdentities:async options=>{
              const unique=await artistSnapshots(options,localization?.discovery);
              // The provider must bind its own artist IDs. Never expose a
              // reviewed link to general name discovery or the LRCLIB path.
              const providerLink=localization?.catalogLink??link;
              if(providerLink&&['netease','qq'].includes(independentProvider(api.name)))unique.push(providerLink);
              return unique;
            }}:{})};
            const {artist,title,...context}=searchTarget;
            if(api.name==='LRCAPI')context.deferTimingSearch=search=>{deferred=search;};
            const validateSong=song=>{
                if(!song)return null;
                const sourceSong=song;
                song=validate(`${label}_validation`,()=>{
                  if(recordingScore(song,searchTarget)<0)findRecording([song],searchTarget);
                  // Native aliases are accepted only through server-verified
                  // complete contributor profiles, never a public binding DTO.
                  if(localization&&!localization.discovery&&!localization.catalogLink)song={...song,creditedArtistNames:localization.aliases};
                  if(recordingScore(song,target)<0)findRecording([song],target);
                  return song;
                });
                return {song,sourceSong};
            };
            const qualify=(song,raw)=>{
              const timing=raw?.timingSource;
              if(!timing||!Object.hasOwn(timing,'corroboration'))return qualifySheet(api,label,song,raw);
              // The adapter owns both sheets. If formatting or admission fails, its
              // independently read primary is the only safe source for line starts.
              if(!raw.corroborationPrimary||api.name!=='NeteaseAPI')return null;
              const primary=qualifySheet(api,label,song,raw.corroborationPrimary);
              if(!primary)return null;
              primary.corroborationCheck='decisive';
              if(sourceVersion!==3||!timingQuality(primary).usable||primary.lyrics.partial||primary.lyrics.instrumental
                ||primary.lyrics.timingSource||primary.lyrics.lines.some(line=>line.vocalTiming)
                ||primaryLineRevision(primary.lyrics.lines,primary.lyrics.lines.map(l=>Math.round(l.timestamp*1000)))!==timing.corroboration?.primaryRevision)return primary;
              try {
                const supplemental=qualifySheet(api,label,song,raw);
                if(supplemental&&validCorroboratedTiming({lines:supplemental.lyrics.lines,timing:supplemental.lyrics.timingSource,
                  primaryID:song.id,primaryDurationMS:Math.round(song.duration*1000),targetDurationMS:r.metadata.duration_ms}))
                  return {...supplemental,corroborationPrimary:primary};
              }catch{/* A malformed optional sheet cannot invalidate the independently qualified primary. */}
              return primary;
            };
            // QQ ends optional App Remote identity work before this deadline.
            const searchMs=Math.max(1,Math.min(providerTimeoutMs,deadline-Date.now())),providerDeadlineAtMS=Date.now()+searchMs;
            const discovered=await withDeadline(async signal=>{
              const fresh=!localization?.catalogLink&&api!==first&&await hintedRecording(api,searchTarget,hintContext,{signal,deadline:Math.min(deadline,Date.now()+providerTimeoutMs),budgetMs:sourceHintBudgetMs,neteaseBudgetMs:neteaseSourceHintBudgetMs,measure});
              signal.throwIfAborted();
              if(fresh){try{
                const bound=validateSong(fresh.song);
                hintCandidate=bound?qualify(bound.song,fresh.lyrics):null;
                if(hintCandidate){
                  if(!needsTimingDiscovery(hintCandidate,{measured:api.supportsVocalTiming===true}))return {candidate:hintCandidate};
                  // Request ownership settles this work; readable formatting
                  // cannot consume the source's remaining discovery budget.
                  req.lyricDelivery?.own(publishCandidate(hintCandidate).catch(()=>{}));
                }
              }catch(error){logLookup(logger,'spotify_lyrics_lookup',{requestID,provider:independentProvider(api.name),reason:error.reason??'source_hint_rejected',...(error.matchDiagnostics?{match:error.matchDiagnostics}:{})});}signal.throwIfAborted();}
              return validateSong(await measure(`${label}_search`,()=>api.searchSong(artist,title,{...context,signal,providerDeadlineAtMS,
                ...(catalogEligible&&!localization&&api.name==='QQMusicAPI'?{onUnmatchedDuet:song=>{duet=catalogDuet(song,target);}}:{}),
                ...(independentProvider(api.name)==='netease'?{onVerifiedArtistCredits,...(sourceVersion===3?{corroboratedWordTiming:true}:{})}:{})})));
            },searchMs,parentSignal);
            if(discovered?.candidate)return discovered.candidate;
            if(!discovered)return hintCandidate;
            // Metadata verification and lyric download are separate network
            // stages. A verified recording must not lose its download budget to
            // slow search/profile reads. Both stages share the fixed request
            // deadline and the same provider slot/cancellation owner.
            stage='lyrics';
            const lyricMs=Math.max(1,Math.min(providerTimeoutMs,deadline-Date.now())),lyricDeadlineAtMS=Date.now()+lyricMs;
            const raw=await withDeadline(signal=>measure(`${label}_lyrics`,()=>api.getLyrics(discovered.sourceSong.id,
              {...searchTarget,signal,song:discovered.sourceSong})),lyricMs,parentSignal);
            let result=qualify(discovered.song,raw);
            if(result&&sourceVersion===3&&api.name==='NeteaseAPI'&&api.hasCorroborationPlan?.(discovered.sourceSong)
              &&timingQuality(result).usable&&!result.lyrics.timingSource&&!result.lyrics.partial&&!result.lyrics.instrumental) {
              // Enter the ordinary hedge now. A waiting or failed donor must not
              // let a later competing line sheet displace this qualified primary.
              const primary={...result,corroborationCheck:'inconclusive'};
              timingContinuations.set(primary,async signal=>{
                const checked=await api.corroborateLyrics(discovered.sourceSong,raw,{...searchTarget,signal,providerDeadlineAtMS:lyricDeadlineAtMS});
                if(!checked)return primary;
                const selected=checked.lyrics===raw?primary:qualify(discovered.song,checked.lyrics)??primary;
                return {...selected,corroborationCheck:checked.check};
              });
              result=primary;
            }
            // A fresh assessment of the same primary carries the new donor
            // verdict even when its plain sheet ties the preview from the hint.
            if(sourceVersion===3&&result&&(result.song.corroborationCheck||result.corroborationCheck)
              &&String(result.song.id)===String(hintCandidate?.song.id))return chooseLyricCandidate(result,hintCandidate);
            // A hint or another provider can win a plain-text tie. Retain both
            // admitted credit contexts independently of the tie winner.
            if(deferred&&result&&!parentSignal.aborted)timingSearches.unshift(async (signal,pages)=>{
              const found=validateSong(await deferred(signal,pages));
              return found&&qualify(found.song,found.sourceSong.lyricsData);
            });
            return chooseLyricCandidate(hintCandidate,result);
          }catch(error){
            if(parentSignal?.aborted)return null;
            logLookup(logger,'spotify_lyrics_lookup',{requestID,provider:independentProvider(api.name),stage,reason:error.reason??error.code??'provider_unavailable',...(error.matchDiagnostics?{match:error.matchDiagnostics}:{})});
            if(error.code==='recording_mismatch')mismatch=error.reason;
            else if(error.code==='provider_timeout'||error.name==='AbortError')timedOut=true;
            else {unavailable=true;logger.info?.('spotify_lyrics_provider_failure',{provider:independentProvider(api.name)});}
            if(hintCandidate&&sourceVersion===3&&api.name==='NeteaseAPI'&&error.code!=='recording_mismatch')
              return {...hintCandidate,corroborationCheck:'inconclusive'};
            return hintCandidate;
          }
        };
        const formatted=new WeakMap();
        const responseFor=candidate=>{if(!formatted.has(candidate)){const work=measure('format',()=>formatCandidate(candidate));formatted.set(candidate,req.lyricDelivery?.own?req.lyricDelivery.own(work):work);}return formatted.get(candidate);};
        const formatCandidate=async selected=>{
          if(!selected.corroborationPrimary)return formatSheet(selected);
          const primary=await responseFor(selected.corroborationPrimary);
          try {
            const response=await formatSheet(selected,primary);
            if(!validCorroboratedResponse(response,r))return primary;
            const durableBinding=spotifyBinding(r,sourceCapsule(response),LYRIC_SELECTION_REVISION,response,{durable:true});
            if(Buffer.byteLength(JSON.stringify({...response,recordingBinding:durableBinding}))>160_000)return primary;
            rememberCorroborationPrimary(response,primary);
            return response;
          }catch(error){req.lyricDelivery?.signal.throwIfAborted();return primary;}
        };
        const formatSheet=async(selected,primary)=>{
        const {song,lyrics,api}=selected,languageDetails=analyzeLyricLanguageFn(lyrics.lines.map(l=>l.text??''),{genres:[],verified:false,
          providerEvidence:lyrics.providerLanguageEvidence,providerSource:providerLanguageSource(api.name,song.id)});
        if(song.artistAliasEvidence||song.searchRecovery)logger.info?.('spotify_lyrics_recovery',{requestID,
          provider:independentProvider(api.name),sourceID:String(song.id),search:song.searchRecovery??'original',
          policy:song.artistAliasEvidence?.policy??null,rules:song.artistAliasEvidence?.performers?.map(p=>p.rule)
            ??(song.artistAliasEvidence?.policy===SPOTIFY_REVIEWED_SOURCE_CAPABILITY?['reviewed_source']:[])});
        const language=dependencies.detectLanguageFn?await detectLanguageFn(lyrics.lines.map(l=>l.text).join('\n')):languageDetails.primary;
        const system=getDefaultRomanizationSystemFn(dependencies.detectLanguageFn?language:languageDetails.pronunciation_language);
        const processor=system==='none'?null:getProcessorFn(language);
        const romanize=async(text,readingRecording)=>processor&&/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/u.test(text)
          ?(await processor.romanize(text,system,{tone_style:'marks',separator:' ',case:'lower',recording:readingRecording})).romanized:text;
        // No query/request backfill. All labels come from the selected provider
        // record; absent labels stay empty for the legacy display DTO only.
        const independentSong={...song,title:typeof song.title==='string'?song.title:'',artist:typeof song.artist==='string'?song.artist:'',source:api.name};
        // The candidate's text, script and source are unchanged. Preserve the
        // primary's readings and avoid romanizing a second copy of every line.
        const [title,artist,lines]=await Promise.all([primary?.song.title.romanized??romanize(independentSong.title),
          primary?.song.artist.romanized??romanize(independentSong.artist),Promise.all(lyrics.lines.map(async(line,i)=>({
          original:line.text,romanized:primary?.lines[i]?.romanized??await romanize(line.text,song),timestamp:line.timestamp??null,
          ...(line.vocalTiming?{vocalTiming:line.vocalTiming}:{})})))]);
        const response=formatMusicResponseFn(independentSong,{title,artist,language,system,lines});
        if(!response)throw new LibraryError('invalid_source',502);
        response.song.album=song.album??null;response.song.duration=song.duration;
        response.metadata={...response.metadata,version:'2.5.0',spotify_response_version:1,selection_revision:LYRIC_SELECTION_REVISION,
          acquisition_started_at:acquisitionStartedAt,language_details:languageDetails,timing_quality:timingQuality(selected),lyric_structure:lyrics.lyricStructure};
        response.quality={...response.quality,partial:lyrics.partial===true,instrumental:lyrics.instrumental===true,synced:response.quality.synced&&timingQuality(selected).usable};
        response.song_details={catalog_id:null,source_id:String(song.id),source:independentProvider(api.name),credits:lyrics.credits??[]};
        response.metadata.word_timing_upgrade_supported=!lyrics.instrumental&&!lyrics.partial&&apis.some(a=>a.supportsVocalTiming===true);
        response.metadata.word_timing_upgrade_version=2;
        if(selected.timingCorrection)response.metadata.timing_correction=selected.timingCorrection;
        if(lyrics.providerTranslation)response.provider_translation=lyrics.providerTranslation;
        if(lyrics.timingSource)publicRawLyrics(response);
        const check=selected.corroborationCheck??song.corroborationCheck;
        if(sourceVersion===3&&api.name==='NeteaseAPI'&&!lyrics.timingSource&&response.quality.synced
          &&!response.quality.partial&&!response.quality.instrumental&&['inconclusive','decisive'].includes(check))response.metadata.corroboration_check=check;
        if(selected.corroborationPrimary)response.metadata.corroboration_verified_at_ms=Math.floor(acquisitionStartedAt);
        attachVocalTiming(response,lyrics,{provider:'spotify',recordingID:r.item_id,sourceID:song.id,
          ...(selected.corroborationPrimary?{corroboratedTargetMS:r.metadata.duration_ms}:{})});
        const bind=()=>{
          response.recordingBinding=spotifyBinding(r,sourceCapsule(response),LYRIC_SELECTION_REVISION,response);
          if(song.artistAliasEvidence?.policy===BILINGUAL_ARTIST_POLICY)
            response.metadata.bilingual_artist_binding=bilingualArtistBinding(song,requestHash,response.recordingBinding.sourceHash);
        };
        bind();
        omitOversizedLanguageEvidence(response);
        if(Buffer.byteLength(JSON.stringify(response))>160_000&&response.metadata.lyric_timing){
          stripVocalTiming(response);bind();
        }
        if([BILINGUAL_ARTIST_POLICY,SPOTIFY_REVIEWED_SOURCE_CAPABILITY,COMPARED_RELEASE_POLICY].includes(song.artistAliasEvidence?.policy)&&!validSpotifyCandidate(song,r,response))
          throw new LibraryError('recording_mismatch');
        req.lyricDelivery?.signal.throwIfAborted();
        return response;
        };
        let publishedCandidate=null;
        const publishCandidate=async candidate=>{
          if(!localizations.length&&(target.creditedArtistIDs||target.isrc)&&needsTimingDiscovery(candidate,{measured:apis.some(api=>api.supportsVocalTiming===true)}))discoverArtists();
          if(!req.lyricDelivery||isLatinScriptFallback(candidate)||needsCompletenessDiscovery(candidate)||chooseLyricCandidate(publishedCandidate,candidate)!==candidate)return;
          const response=await responseFor(candidate);
          if(chooseLyricCandidate(publishedCandidate,candidate)!==candidate)return;
          attachSpotifyMatchEvidence(response,{...candidate.song,id:String(candidate.song.id)});
          publishedCandidate=candidate;req.lyricDelivery.publish(response,{requestID,serverTiming:timings.join(', ')});
        };
        const hedgeOptions=()=>({delayMs:hedgeDelayMs,untimedGraceMs,wordTimingGraceMs:Math.min(wordTimingGraceMs,Math.max(0,deadline-Date.now())),scriptGraceMs:Math.min(providerTimeoutMs,Math.max(0,deadline-Date.now())),chooseCandidate:chooseLyricCandidate,signal:req.lyricDelivery?.signal,onCandidate:publishCandidate,continueCandidate:candidate=>timingContinuations.get(candidate)});
        // Resolve the reviewed ID before a faster complete sheet can end the
        // hedge or be published as a preview. Keep the same request deadline.
        let selected=first&&await hedgedLookup([first],lookup,hedgeOptions());
        if(!selected)selected=await hedgedLookup(remaining,lookup,hedgeOptions());
        if(needsTimingDiscovery(selected,{measured:apis.some(api=>api.supportsVocalTiming===true)})&&!localizations.length
          &&(target.creditedArtistIDs||target.isrc)&&Date.now()<deadline) {
          const discovery=await discoverArtists();
          const names=artistDiscoveryNames(discovery,target);if(names)localizations.push({names,discovery});
        }
        if(needsTimingDiscovery(selected,{measured:apis.some(api=>api.supportsVocalTiming===true)})&&localizations.length&&Date.now()<deadline) {
          // One bounded native-name continuation. A readable baseline stays
          // available; every provider must validate its own recording anew.
          selected=chooseLyricCandidate(selected,await hedgedLookup(remaining.filter(api=>localizations[0].discovery||independentProvider(api.name)!=='netease'),
            (api,signal)=>lookup(api,signal,localizations[0]),hedgeOptions()));
        }
        // Independent catalog work is a last resort. Leave room inside the
        // existing deadline to fetch the target itself and its lyric sheet.
        const budget=Math.min(4300,deadline-Date.now()-2300);
        if(catalogEligible&&!duet&&remaining.some(api=>api.name==='QQMusicAPI'))
          duet=featuredSearchHint(selected?.song,target,localizations[0]?.names[0]);
        // An unresolved second performer is a credit shortfall even when
        // another timed source has answered. Never displace measured words
        // unless the two sheets also agree on the words and clock.
        if(catalogEligible&&budget>0&&(needsTimingDiscovery(selected)||duet)&&!req.lyricDelivery?.signal?.aborted) {
          // Keep even a transliteration as a veto on changing a measured duet.
          const reference=duet?selected:
            selected&&timingQuality(selected).usable&&!selected.lyrics.partial&&!isLatinScriptFallback(selected)?selected:null;
          const compareAlbums=target.creditedArtistsComplete===false&&!duet&&!!reference
            &&!reference.lyrics.lines.some(l=>l.vocalTiming)&&needsTimingDiscovery(reference);
          let credit;
          const links=await measure('catalog_artist',()=>withDeadline(async signal=>resolveCatalogArtist(target,
            {apis:remaining,signal,refresh:options.refresh===true,duet,compareClock:!!reference,compareAlbums,
             identities:discoveryWork?await identities.read({signal}):[],onLocalizedCredit:v=>{credit=v;}}),budget,req.lyricDelivery?.signal)).catch(()=>[]);
          // A lead on a different release must never reach normal provider
          // admission, profile resolution, previews or the localized retry.
          const comparisonOnly=credit?.catalog.kind==='comparison-recording';
          const directCredit=comparisonOnly?undefined:credit;
          missingCredit=directCredit;
          missingLinks=links;
          const linkFor=api=>{
            const provider=independentProvider(api.name);
            if(!['qq','netease'].includes(provider))return null;
            return links.find(v=>v[provider+'ID'])??directCredit;
          };
          const linked=remaining.filter(linkFor);
          if((linked.length||comparisonOnly)&&Date.now()<deadline) {
            const releases=new Map(),attempts=[];
            const retry=async(api,signal)=>{
              const extra=await lookup(api,signal,{catalogLink:linkFor(api),credit:directCredit,
                onAlternateReleases:credit?rows=>releases.set(api,rows):undefined,discovery:localizations[0]?.discovery});
              // Compare before the hedge can publish even a preview.
              if(catalogUpgrade(reference,extra,target,directCredit))return extra;
              if(!extra||!directCredit||duet||signal.aborted||Date.now()>=deadline)return null;
              attempts.push(extra);
              const match=recoverCatalogTiming(reference,attempts,target,directCredit);
              if(!match)return null;
              // An oversized response can lose its timing during formatting.
              // Never drop words from the reference for another line sheet.
              const remainingMs=deadline-Date.now()-2*cacheTimeoutMs-150;
              if(remainingMs<=0)return null;
              const response=await withDeadline(()=>formatCandidate(match),Math.min(remainingMs,2500),signal);
              if(signal.aborted||!response.metadata.lyric_timing)return null;
              formatted.set(match,Promise.resolve(response));
              return match;
            };
            const recovered=linked.length?await hedgedLookup(linked,retry,hedgeOptions()):null;
            // Prefer a fully identified duet for an otherwise equivalent sheet.
            selected=recovered?.song.artistAliasEvidence?.catalog?.duet?chooseLyricCandidate(recovered,selected):chooseLyricCandidate(selected,recovered);
            // Keep the original answer until a whole measured sheet agrees
            // with the line-only reference. No provisional answer, hint or
            // context write can escape the comparison.
            // Optional reads share one window, including delayed hedges.
            // Leave room before the delivery timeout to send the fallback.
            // Inconclusive retention can still need a cache read and write.
            const compareUntil=Math.min(deadline-2*cacheTimeoutMs-150,Date.now()+2500);
            if(credit&&compareAlbums&&reference===selected&&Date.now()<compareUntil) {
              await responseFor(reference);
              const providers=remaining.filter(api=>releases.has(api)||(comparisonOnly
                ?!linkFor(api)&&['qq','netease'].includes(independentProvider(api.name)):api.name==='KugouAPI'));
              const compare=(api,parent)=>Date.now()>=compareUntil?null:withDeadline(async signal=>{
                const provider=independentProvider(api.name);
                const known=[...await identities.read({signal}),...(localizations[0]?.discovery?.identities??[])];
                const result=await compareReleases({api,provider,target,reference,credit,rows:releases.get(api),signal,compareUntil,identities:known,
                  link:links.find(v=>v[provider+'ID']),qualify:(song,raw)=>qualifySheet(api,api.name,song,raw)});
                // Formatting can strip oversized timing. Don't replace a
                // usable reference unless the delivered sheet still qualifies.
                if(!result||signal.aborted)return null;
                // An unselected format must not keep the delivery open.
                const sheet=await formatCandidate(result);
                if(signal.aborted||Date.now()>=compareUntil)return null;
                formatted.set(result,Promise.resolve(sheet));
                return result;
              },Math.max(1,Math.min(providerTimeoutMs,compareUntil-Date.now())),parent).catch(()=>null);
              selected=chooseLyricCandidate(selected,await hedgedLookup(providers,compare,hedgeOptions()));
            }
          }
        }
        // Only spend remaining time after measured and native-name discovery.
        if(timingSearches.length&&selected&&!selected.lyrics.instrumental&&!timingQuality(selected).usable&&Date.now()<deadline&&!req.lyricDelivery?.signal?.aborted) {
          const extra=await withDeadline(signal=>measure('LRCAPI_timing',async()=>{
            const pages=new Map();
            for(const search of timingSearches) {
              signal.throwIfAborted();
              const found=await search(signal,pages).catch(()=>null);
              if(found&&timingQuality(found).usable)return found;
            }
          }),
            Math.min(providerTimeoutMs,Math.max(1,deadline-Date.now())),req.lyricDelivery?.signal).catch(()=>null);
          selected=chooseLyricCandidate(selected,extra);
        }
        if(!selected&&catalogEligible&&sourceVersion===3&&!duet&&target.creditedArtistsComplete===false
          &&!req.lyricDelivery?.signal?.aborted) {
          const name=missingCredit?.nativeName??missingLinks[0]?.nativeName??localizations[0]?.names[0]??nativeNames.get(artistKey);
          const budget=Math.min(3000,providerTimeoutMs,deadline-Date.now()-2*cacheTimeoutMs-500);
          if(name&&/\p{Script=Han}/u.test(name)&&budget>0) {
            const attempts=remaining.filter(api=>['QQMusicAPI','NeteaseAPI'].includes(api.name)).map(api=>{
              const provider=independentProvider(api.name);
              return measure(provider+'_missing',()=>withDeadline(signal=>recoverMissingRecording({api,provider,target,name,
                credit:missingCredit,link:missingLinks.find(v=>v[provider+'ID']),signal,
                readIdentities:options=>artistSnapshots(options,localizations[0]?.discovery),
                qualify:(song,lyrics)=>qualifySheet(api,provider,song,lyrics)}),budget,req.lyricDelivery?.signal)).catch(()=>null);
            });
            for(const result of await Promise.all(attempts))selected=chooseLyricCandidate(selected,result);
          }
        }
        if(!selected)return timedOut?{status:504,body:{code:'provider_timeout'}}:unavailable?{status:502,body:{code:'provider_unavailable'}}
          :mismatch?{status:409,body:{code:'recording_mismatch',reason:mismatch}}:{status:404,body:{code:'lyrics_absent'}};
        const {song}=selected;
        // The dialect estimate belongs only to the final selected source, after
        // the hedged lookup settles; early-published responses never carry it.
        const formattedResponse=await responseFor(selected);
        const response=withProviderDialect(formattedResponse,resolveProviderDialect(formattedResponse,{song,target}));
        if(response!==formattedResponse&&corroborationPrimaryResponse(formattedResponse))rememberCorroborationPrimary(response,corroborationPrimaryResponse(formattedResponse));
        req.lyricDelivery?.signal.throwIfAborted();
        let ttlMs=lyricResponseLifetimeMs(response);
        if(response.metadata.lyric_timing?.corroboration)ttlMs=Math.min(ttlMs,remainingCorroborationMs(response));
        // Late ordinary work cannot replace a newer explicit refresh in memory.
        const candidate={id:String(song.id),title:song.title,artist:song.artist,duration:song.duration,
          ...(song.neteaseTitleEvidence||song.artistAliasEvidence||song.qqLanguageMarkerEvidence?{source:song.source}:{}),
          ...(song.artistAliasEvidence?.songMID?{qqMID:song.qqMID}:{}),
          ...(song.artistAliasEvidence?.source?.subtitle?{subtitle:song.subtitle}:{}),
          ...Object.fromEntries(['neteaseTitleEvidence','artistAliasEvidence','qqLanguageMarkerEvidence'].filter(k=>song[k]!==undefined).map(k=>[k,structuredClone(song[k])])),
          ...Object.fromEntries(['album','providerAlbumID','creditedArtistNames','creditedArtistIDs','creditedArtistMIDs','isrc','explicit'].filter(k=>song[k]!==undefined).map(k=>[k,song[k]]))};
        const catalog=song.artistAliasEvidence?.catalog;
        if(catalog?.kind==='localized-recording'&&catalog.spotifyID===target.creditedArtistIDs?.[0]
          &&song.creditedArtistNames?.length===1&&normalizeRecordingText(catalog.nativeName)===normalizeRecordingText(song.artist)
          &&validSpotifyCandidate(candidate,r,response)&&recordingScore(candidate,target)>=0)
          nativeNames.set(artistKey,song.artist);
        const entry={response,candidate,metadata:{acquisition_started_at:acquisitionStartedAt}};
        if(canHint)verifiedContext=verifiedContext??contexts.spotify(r,response,acquisitionStartedAt);
        if(verifiedContext)contexts.save(contexts.hint(verifiedContext,selected,acquisitionStartedAt));
        const sharedAvailable=()=>redis&&!cacheUnavailable(redis);
        const write=observed=>withDeadline(()=>setCachedFn(redis,key,entry,ttlMs/1000,observed),cacheTimeoutMs)
          .catch(error=>suspendCache(redis,error));
        if(uncertain(response)) {
          // Compare the same shared value in the retention policy and the atomic
          // write. A racing sheet gets a fresh evaluation, even if it started earlier.
          let observed=sharedAvailable()?await readShared():null;
          for(let attempt=0; ; attempt++){
            const old=cache.get(key);
            const conclusive=value=>value.response.metadata.corroboration_check!=='inconclusive';
            const current=[old,observed].filter(value=>value&&validCached(value,r,sourceVersion))
              .sort((a,b)=>b.metadata.acquisition_started_at-a.metadata.acquisition_started_at || Number(conclusive(b))-Number(conclusive(a)))[0];
            if(current&&(current.metadata.acquisition_started_at>acquisitionStartedAt
              ||current.metadata.acquisition_started_at===acquisitionStartedAt&&conclusive(current)
              ||canRetainCorroboratedResponse(current.response,response,r))) {
              if(current!==old)cache.set(key,current,{ttlMs:current.response.metadata.lyric_timing?.corroboration
                ?remainingCorroborationMs(current.response):lyricResponseLifetimeMs(current.response)});
              return {status:200,body:current.response,candidate:current.candidate};
            }
            if(attempt===2||!sharedAvailable()||await write(observed)!==0)break;
            observed=await readShared();
          }
        }
        const old=cache.get(key);
        if(!old||acquisitionStartedAt>=(old.metadata.acquisition_started_at??0)){
          cache.set(key,entry,{ttlMs});
          if(!uncertain(response)&&sharedAvailable())waitUntilFn(write(undefined));
        }
        return {status:200,body:response,candidate};
        }finally{identities.close();}
      };
      const task=compute();inflight.set(workKey,task);
      try{return send(await task);}finally{if(inflight.get(workKey)===task)inflight.delete(workKey);}
    }catch(error){return reply(error instanceof LibraryError?error.status:502,{code:error instanceof LibraryError?error.code:'provider_unavailable'});}
  },{waitUntilFn});
}
