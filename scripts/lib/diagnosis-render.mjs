// Plain-text rendering of a diagnose-song report, short enough to read on a phone.
const s=n=>Number.isFinite(n)?`${Math.round(n*1000)/1000} s`:'?';
const list=value=>Array.isArray(value)?value.join(', '):value??'';
const short=(id,n=12)=>id?String(id).slice(0,n):'—';
// Recording-match diagnostics: candidate count and the first few verdicts.
function matchText(match) {
 if(!match||typeof match!=='object')return '';
 const rows=(match.candidates??[]).slice(0,4).map(c=>`${c.sourceID} ${c.accepted?`✓${Math.round(c.score*100)/100}`:`✗${c.reason??''}`}`);
 return ` [${match.totalCandidates??rows.length} candidates${rows.length?': '+rows.join(', '):''}${(match.candidates?.length??0)>4?', …':''}]`;
}

function recordingLine(r) {
 if(r?.version===3){const m=r.metadata;return `spotify:${r.item_id}  ${m.title} — ${list(m.artists)} · ${m.album??'(no album)'} · ${s(m.duration_ms/1000)} · ${m.observation}${m.isrc?` · ISRC ${m.isrc}`:''}`;}
 return `${r.catalog_id?`apple:${r.catalog_id} (${r.storefront??'?'})`:'manual'}  ${r.title} — ${r.artist} · ${r.album??'(no album)'} · ${s(r.duration)}${r.isrc?` · ISRC ${r.isrc}`:''}`;
}
function lyricLine(l) {
 if(!l)return 'nothing';
 const words=l.measuredWords?` · ${l.measuredWords.covered}/${l.measuredWords.total} words measured${l.measuredWords.complete?' (complete)':''}`:l.wordCues?` · ${l.wordCues} word cues`:'';
 const language=l.language?` · ${l.language.primary}${l.language.pronunciation&&l.language.pronunciation!==l.language.primary?`/${l.language.pronunciation}`:''}`:'';
 return `${l.format} · ${l.lines} rows (${l.timedLines} timed)${words}${language}${l.partial?' · partial':''}${l.instrumental?' · instrumental':''}${l.corroborated?' · corroborated':''}`;
}
function songLine(song) {
 if(!song)return 'no match';
 return `${song.id??'?'} ${song.title??''} · ${list(song.creditedArtistNames)||song.artist||''} · ${song.album??''} · ${s(song.duration)}`;
}
function callLine(c) {
 const args=c.method==='searchSong'?`"${c.args.artist}", "${c.args.title}"`:c.args.id;
 const head=`${c.provider}.${c.method}(${args}) ${c.ms??'?'} ms → `;
 if(c.error)return head+`✗ ${c.error.code}${c.error.reason?` (${c.error.reason})`:''}${matchText(c.error.match)}`;
 if(c.method==='searchSong')return head+songLine(c.result);
 if(c.method==='getRecording')return head+`${songLine(c.result?.song)}; ${lyricLine(c.result?.lyrics)}`;
 return head+lyricLine(c.result);
}
function outcomeLines(o,indent='  ') {
 if(!o)return [`${indent}nothing`];
 const lang=o.languageAnalysis?` · language ${o.languageAnalysis.primary}${o.languageAnalysis.pronunciation_language?` (reading ${o.languageAnalysis.pronunciation_language}, ${o.languageAnalysis.pronunciation_basis})`:''}`:o.language?` · language ${o.language}`:'';
 const dialect=o.dialect?` · provider dialect ${o.dialect}`:'';
 return [`${indent}${o.provider??'?'} ${o.songID??''} “${o.title??''}” · ${o.timing?.source??(o.lineTimed?'line timing':'no timing')}${o.timing?.corroborated?' (corroborated)':''}`,
  ...(o.offsetMS==null?[]:[`${indent}reviewed default · ${s(Math.abs(o.offsetMS)/1000)} ${o.offsetMS<0?'earlier':'later'}`]),
  `${indent}${o.rows} rows, ${o.timedRows} line-timed, ${o.measuredWords.covered}/${o.measuredWords.total} words measured${o.measuredWords.complete?' (complete)':''}${lang}${dialect}`,
  `${indent}translation rows ${o.translationRows} · credits ${o.credits} · recording verified ${o.recordingVerified} · cache lifetime ${o.lifetimeHours} h`];
}

export function renderDiagnosis(r) {
 const a=r.acquisition,out=[];
 out.push(`Recording  ${recordingLine(r.recording)}`);
 const ev=r.identity??{};
 out.push(`           identity from ${ev.source??'?'}${ev.playable===false?' · NOT PLAYABLE':ev.playable?' · playable':''}${ev.releaseDate?` · released ${ev.releaseDate}`:''}`);
 if(ev.route)out.push(`           request: ${ev.route}`);
 if(ev.warning&&!ev.route)out.push(`           WARNING ${ev.warning}`);
 const b=r.backend;
 out.push(`Backend    local ${short(b.localCommit,8)}${b.dirty?' (uncommitted changes)':''} · production ${b.deployedCommit?short(b.deployedCommit,8):`unknown (${b.deployedError??'not read'})`}${b.deployedCommit&&b.localCommit&&b.deployedCommit!==b.localCommit?' · LOCAL CODE DIFFERS FROM PRODUCTION':''}`);
 out.push(`           selection ${b.selectionRevision} · Apple catalog ${b.appleCatalog?'configured':'not configured (local result may differ)'}`);
 out.push('',`Provider calls (${r.mode}, ${a.elapsedMS} ms)`);
 for(const c of a.providerCalls)out.push('  '+callLine(c));
 if(!a.providerCalls.length)out.push('  none');
 out.push('','Candidates admitted to selection');
 for(const c of a.candidates)out.push(`  ${c.id}${c.selected?' ★':'  '} ${c.provider} ${c.songID} · ${lyricLine(c)}${c.lineTimingUsable===false?' · line timing unusable':''}${c.scriptFit===-1?' · Latin fallback':''}${c.timingCorrection?` · timing ${c.timingCorrection}`:''}`);
 if(!a.candidates.length)out.push('  none');
 if(a.rejections.length){out.push('','Rejected by admission');for(const x of a.rejections)out.push(`  ${x.provider}${x.stage?` [${x.stage}]`:''}: ${x.reason}${matchText(x.match)}`);}
 if(a.failures.length){out.push('','Provider failures');for(const x of a.failures)out.push(`  ${x.event} ${list(x.details)}`);}
 if(a.selections.length){
  out.push('','Selection (earlier vs candidate → kept)');
  for(const x of a.selections)out.push(`  ${x.current??'∅'} vs ${x.candidate??'∅'} → ${x.selected??'∅'}  ${x.rule}${x.detail?` (${x.detail.earlierWords} vs ${x.detail.candidateWords})`:''}${x.note?` [${x.note}]`:''}${x.callers?.length?`  @${x.callers.join(', ')}`:''}`);
 }
 const hosts={};for(const t of a.traffic){const host=t.address.split('/')[0];hosts[host]=(hosts[host]??0)+1;}
 const failed=a.traffic.filter(t=>t.error||t.status>=400);
 out.push('',`HTTP       ${a.traffic.length} requests: ${Object.entries(hosts).map(([h,n])=>`${h} ${n}`).join(', ')||'none'}${failed.length?` · ${failed.length} failed (${[...new Set(failed.map(t=>t.error??t.status))].join(', ')})`:''}`);
 out.push('','Fresh acquisition result');
 out.push(...(a.error?[`  ✗ ${a.error.code}${a.error.status?` (HTTP ${a.error.status})`:''}`]:outcomeLines(a.outcome)));
 const c=r.cache;
 out.push('','Production cache');
 if(c.library?.read) {
  const d=c.library.document;
  out.push(`  library pointer ${short(c.library.requestKey,16)}: ${d?`document ${short(d.id)} checked ${d.checkedAt} (${d.ageHours} h old, lifetime ${d.lifetimeHours} h) → ${d.fresh?'fresh':'stale'}${d.needsRefresh?' · source flagged for refresh':''}${d.appRefuses?' · production would not serve it to this request':''}`:'no document under the current selection revision'}`);
  if(d)out.push(...outcomeLines(d,'    '));
  for(const p of c.library.pointers??[])if(!p.matchesRoute||p.selectionRevision!==b.selectionRevision)
   out.push(`    other stored request ${short(p.requestKey,16)} (${p.selectionRevision===b.selectionRevision?'current revision':p.selectionRevision}): document ${short(p.documentID)} checked ${p.checkedAt}`);
 }else out.push(`  library not read (${c.library?.reason??c.library?.error??'?'})`);
 if(c.responseCache?.read)out.push(`  response cache ${short(c.responseCache.key,20)}: ${c.responseCache.present?`${c.responseCache.source} ${c.responseCache.songID} ${c.responseCache.timing??'no word timing'} · ${c.responseCache.rows} rows · ${c.responseCache.ageMinutes} min old · ${{true:'production reuses it',false:'production does not reuse it'}[c.responseCache.reused]??'reuse unknown'}`:'empty'}`);
 else out.push(`  response cache not read${c.responseCache?.error?` (${c.responseCache.error})`:''}`);
 out.push('','The app gets',`  ${r.serving.serves.toUpperCase()}${r.serving.documentID?` ${short(r.serving.documentID)}`:''}: ${r.serving.reason}`);
 if(r.serving.served)out.push(...outcomeLines(r.serving.served,'    '));
 if(r.serving.serves!=='fresh'&&r.acquisition.outcome&&r.cache.library?.document)
  out.push('  To replace it now with the fresh result (owner-reported case, after a fix is deployed): add --refresh');
 out.push('  The phone also keeps its own copy until it next refreshes the song.');
 if(r.addedCase)out.push('',`Corpus case ${r.addedCase.caseID} → ${r.addedCase.corpus}`,`  cassette ${r.addedCase.cassette} (${r.addedCase.interactions} responses, replay ${r.addedCase.latency}${r.addedCase.faithful?'':' — NOT FAITHFUL: '+r.addedCase.divergence})`,
  ...(r.addedCase.failingCommit?[`  failing recording at deployed ${r.addedCase.failingCommit}; a re-record after the fix keeps it. Once the fix is on main: --fix-commit <sha> --case-id ${r.addedCase.caseID}`,
   ...(r.addedCase.expectationMet?['  THE DEPLOYED COMMIT ALREADY MEETS THIS EXPECTATION: check the expectation, or whether the fault is app-side, intermittent or already gone.']:[])]:[]),
  `  expectation ${JSON.stringify(r.addedCase.expect)} → ${r.addedCase.expectationMet?'met by the live result':'NOT met by the live result (the test fails until fixed)'}`,
  ...(r.addedCase.providerFailures?.length?[`  PROVIDER FAILURES RECORDED: ${r.addedCase.providerFailures.join(', ')}. The replay reproduces them; if a provider was down, re-record once it answers.`]:[]));
 return out.join('\n');
}

export function renderRefresh(r) {
 if(!r.refreshed&&r.before===undefined)return `Refresh refused: ${r.reason}`;
 return [`${r.refreshed?'Refreshed':'Tried to refresh'} the production entry for ${recordingLine(r.recording)}`,`  before: ${r.before?`${short(r.before.id)} ${r.before.timing?.source??'no word timing'} · ${r.before.rows} rows`:'nothing stored'}`,
  `  after:  ${r.after?`${short(r.after.id)} ${r.after.timing?.source??'no word timing'} · ${r.after.rows} rows`:'nothing stored'} (${r.state}${r.refreshError?`, ${r.refreshError}`:''})`,
  ...(r.refreshed?[]:[`  production refused the refresh: ${r.reason}`]),
  '  Writes what the app\'s reload writes: this song\'s library entry (for Apple Music, also the recording head its other',
  '  storefronts read), its response and verified-context cache entries, and the shared artist caches the lookup touched.'].join('\n');
}
