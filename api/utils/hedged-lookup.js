import {chooseLyricCandidate,timingQuality,hasCompleteMeasuredVocalTiming,measuredSelectionProtected} from './lyric-selection.js';
import {isLatinScriptFallback} from './lyric-script.js';
import {needsCompletenessDiscovery} from './lyric-completeness.js';
// At most two lookups run at once. Only the caller's validated results compete.
// Within the upgrade budget, plain text still needs a line provider even
// once the last word provider has failed. A usable line needs only words.
export function hedgedLookup(apis, lookup, {delayMs=350, untimedGraceMs=350,wordTimingGraceMs=0,scriptGraceMs=Math.max(untimedGraceMs,wordTimingGraceMs),completenessGraceMs=scriptGraceMs,chooseCandidate=chooseLyricCandidate,signal,onCandidate,continueCandidate}={}) {
  return new Promise(resolve=> {
    let next=0, active=0, finished=false, untimed=null, hedgeTimer, graceTimer,wordTimer,scriptTimer,completenessTimer,wordDeadline=null,scriptDeadline=null,completenessDeadline=null,lineWordStarted=false;
    const controllers=new Map(),queue=apis.map(api=>({api,run:lookup}));
    const capableRemaining=()=>[...controllers.values(),...queue.slice(next).map(slot=>slot.api)].some(api=>api.supportsVocalTiming===true);
    const finish=value=> {
      if(finished) return;
      finished=true; clearTimeout(hedgeTimer); clearTimeout(graceTimer);clearTimeout(wordTimer);clearTimeout(scriptTimer);clearTimeout(completenessTimer);signal?.removeEventListener('abort',abort);
      for(const controller of controllers.keys()) controller.abort();
      resolve(value);
    };
    const keepWordOpportunity=(lineTimed=false)=> {
      clearTimeout(graceTimer);
      // Preserve the pre-existing line-to-word opportunity when plain text
      // advances to line timing. Repeated progress within either phase cannot
      // renew it; provider and caller deadlines remain unchanged.
      if(wordDeadline===null||lineTimed&&!lineWordStarted){
        clearTimeout(wordTimer);wordDeadline=Date.now()+wordTimingGraceMs;
        wordTimer=setTimeout(()=>finish(untimed),wordTimingGraceMs);
      }
      lineWordStarted ||= lineTimed;
    };
    const launch=()=> {
      if(finished || next>=queue.length || active>=2) return;
      const {api,run,primary}=queue[next++],controller=new AbortController();
      controllers.set(controller,api); active++;
      Promise.resolve().then(()=>primary?run(controller.signal):run(api,controller.signal)).catch(()=>null).then(async result=> {
        controllers.delete(controller); active--;
        if(finished) return;
        // A delayed event-loop turn cannot extend the fixed upgrade window.
        if(wordDeadline!==null&&Date.now()>=wordDeadline||scriptDeadline!==null&&Date.now()>=scriptDeadline||completenessDeadline!==null&&Date.now()>=completenessDeadline){finish(untimed);return;}
        // A provider can offer an independently qualified primary before an optional
        // upgrade. Ordinary lookups keep their place and both share the same two slots.
        const continuation=!primary&&result&&continueCandidate?.(result);
        if(continuation)queue.push({api,run:continuation,primary:result});
        if(primary&&untimed===primary&&result)untimed=chooseCandidate(result,primary);
        if(result&&(isLatinScriptFallback(result)||isLatinScriptFallback(chooseCandidate(untimed,result)))) {
          untimed=chooseCandidate(untimed,result);
          if(isLatinScriptFallback(untimed)) {
            clearTimeout(graceTimer);clearTimeout(wordTimer);wordDeadline=null;lineWordStarted=false;
            if(scriptDeadline===null){scriptDeadline=Date.now()+scriptGraceMs;scriptTimer=setTimeout(()=>finish(untimed),scriptGraceMs);}
          }
          while(active<2&&next<queue.length)launch();
          if(active===0&&next>=queue.length)finish(untimed);
          return;
        }
        if(result&&scriptDeadline!==null){clearTimeout(scriptTimer);scriptDeadline=null;}
        if(result&&needsCompletenessDiscovery(chooseCandidate(untimed,result))) {
          untimed=chooseCandidate(untimed,result);clearTimeout(graceTimer);clearTimeout(wordTimer);wordDeadline=null;lineWordStarted=false;
          if(completenessDeadline===null){completenessDeadline=Date.now()+completenessGraceMs;completenessTimer=setTimeout(()=>finish(untimed),completenessGraceMs);}
          while(active<2&&next<queue.length)launch();
          if(active===0&&next>=queue.length)finish(untimed);
          return;
        }
        if(result&&completenessDeadline!==null){clearTimeout(completenessTimer);completenessDeadline=null;}
        const complete=result&&!result.lyrics.partial&&timingQuality(result).usable;
        if(complete) {
          untimed=chooseCandidate(untimed,result);
          if(wordTimingGraceMs<=0||!untimed.lyrics.timingSource?.corroboration&&hasCompleteMeasuredVocalTiming(untimed)||measuredSelectionProtected(untimed)||!capableRemaining())finish(untimed);
          else {
            keepWordOpportunity(true);
            // Readable formatting never holds a lookup slot. At most two
            // existing providers run, with one non-resetting upgrade deadline.
            while(active<2&&next<queue.length&&capableRemaining())launch();
          }
          if(onCandidate)try{await onCandidate(untimed);}catch{}
          return;
        }
        const continued=result&&!complete;
        if(result) {
          if(!complete) {
            if(!untimed)untimed=result;
            else untimed=chooseCandidate(untimed,result);
            // Plain text is immediately readable too. Its short presentation
            // grace must not abort a capable source inside the already-configured
            // word opportunity. Repeated plain progress cannot reset it.
            if(wordTimingGraceMs>0&&!untimed.lyrics.instrumental&&(capableRemaining()||!timingQuality(untimed).usable))keepWordOpportunity();
            else if(wordDeadline===null&&!graceTimer)graceTimer=setTimeout(()=>finish(untimed),untimedGraceMs);
            // Keep the existing provider schedule independent of presentation
            // formatting. This is the same successor launch as below.
            launch();
          }
          if(onCandidate) {try{await onCandidate(untimed);}catch{/* Optional preview only. */}if(finished)return;}
        }
        if(!continued)launch();
        if((active===0 && next>=queue.length)||(wordDeadline!==null&&!capableRemaining()&&timingQuality(untimed).usable)) finish(untimed);
      });
    };
    const abort=()=>finish(untimed);signal?.addEventListener('abort',abort,{once:true});
    if(!apis.length||signal?.aborted) { finish(null); return; }
    launch();
    hedgeTimer=setTimeout(launch,delayMs);
  });
}
