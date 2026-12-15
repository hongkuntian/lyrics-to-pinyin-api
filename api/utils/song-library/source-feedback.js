import {LibraryError} from './store.js';

// Lyric source feedback: per automatic library document, how many devices were
// shown it, and how many kept a lyric source the person chose by hand in its
// place, split by what the kept choice changed (words, or timing alone). The
// app decides and deduplicates on the device; the server keeps three totals.
// Contract: SONG_LIBRARY.md, "Lyric source feedback".
export const SOURCE_FEEDBACK_CHANGES=Object.freeze(['timing','words']);
// Operator inspection defaults: enough showings to read a rate, a rate worth a
// look, and a count that is worth a look when reports agree with it.
export const SOURCE_FEEDBACK_THRESHOLDS=Object.freeze({minimumShown:20,keptRate:0.1,minimumKept:3});
const invalid=()=>new LibraryError('invalid_request',400);
const badThresholds=()=>Object.assign(new Error('invalid_feedback_thresholds'),{code:'invalid_feedback_thresholds'});

// Exactly one of shown (true) or kept ("timing" or "words"), for one document.
export function sourceFeedbackEvent(input) {
  if(typeof input.documentID!=='string'||!/^[a-f0-9]{64}$/.test(input.documentID)||
    typeof input.sourceHash!=='string'||!input.sourceHash||input.sourceHash.length>128)throw invalid();
  const shown=Object.hasOwn(input,'shown'),kept=Object.hasOwn(input,'kept');
  if(shown===kept||(shown&&input.shown!==true)||(kept&&!SOURCE_FEEDBACK_CHANGES.includes(input.kept)))throw invalid();
  return {documentID:input.documentID,sourceHash:input.sourceHash,shown:shown?1:0,
    keptTiming:input.kept==='timing'?1:0,keptWords:input.kept==='words'?1:0};
}
// Totals exist only for a public automatic document whose content the device
// saw. A private selected source reads as absent, so its existence never leaks.
export function feedbackDocument(doc,event) {
  if(!doc||doc.selectedSourceCapsule||doc.selectedSource)throw new LibraryError('document_not_found',404);
  if(doc.sourceHash!==event.sourceHash)throw new LibraryError('source_changed');
  return doc;
}
// One atomic statement; nothing about the caller is stored.
export async function recordSourceFeedback(db,event) {
  await db.query(`INSERT INTO lyric_source_feedback_totals(document_id,shown,kept_timing,kept_words) VALUES($1,$2::bigint,$3::bigint,$4::bigint)
    ON CONFLICT(document_id) DO UPDATE SET shown=lyric_source_feedback_totals.shown+EXCLUDED.shown,
      kept_timing=lyric_source_feedback_totals.kept_timing+EXCLUDED.kept_timing,kept_words=lyric_source_feedback_totals.kept_words+EXCLUDED.kept_words`,
    [event.documentID,event.shown,event.keptTiming,event.keptWords]);
}

function thresholds(options) {
  const value={...SOURCE_FEEDBACK_THRESHOLDS,...Object.fromEntries(Object.entries(options).filter(([,v])=>v!==undefined))};
  if(!Number.isInteger(value.minimumShown)||value.minimumShown<1||!Number.isInteger(value.minimumKept)||value.minimumKept<1||
    typeof value.keptRate!=='number'||!(value.keptRate>0&&value.keptRate<=1))throw badThresholds();
  return value;
}
// Why a document deserves a look, from its totals and the correction reports
// already filed against it. An empty list means nothing stands out.
export function feedbackReasons(row,options={}) {
  const limits=thresholds(options),kept=row.keptTiming+row.keptWords;
  const reasons=[];
  if(row.shown>=limits.minimumShown&&kept/row.shown>=limits.keptRate)reasons.push('elevated_kept_rate');
  if(kept>=limits.minimumKept&&row.lyricReports+row.timingReports>0)reasons.push('kept_with_reports');
  return reasons;
}
// Read-only operator view. Investigating is a person's job: nothing here
// changes a document, a request pointer or the selection rules.
export async function sourceFeedbackReport(db,{limit=100,...options}={}) {
  const limits=thresholds(options);
  if(!Number.isInteger(limit)||limit<1||limit>1000)throw badThresholds();
  const {rows}=await db.query(`SELECT t.document_id,t.shown::text AS shown,t.kept_timing::text AS kept_timing,t.kept_words::text AS kept_words,
      d.response->'song'->'title'->>'original' AS title,d.response->'song'->'artist'->>'original' AS artist,d.response->'metadata'->>'source' AS source,
      (SELECT count(*) FROM correction_reports r WHERE r.document_id=t.document_id AND r.category='lyrics')::int AS lyric_reports,
      (SELECT count(*) FROM correction_reports r WHERE r.document_id=t.document_id AND r.category='timing')::int AS timing_reports
    FROM lyric_source_feedback_totals t JOIN lyric_documents d ON d.id=t.document_id
    WHERE t.kept_timing+t.kept_words>0 ORDER BY t.kept_timing+t.kept_words DESC,t.document_id LIMIT 1000`);
  const documents=rows.map(row=>{
    const entry={documentID:row.document_id,title:row.title,artist:row.artist,source:row.source,shown:Number(row.shown),
      keptTiming:Number(row.kept_timing),keptWords:Number(row.kept_words),lyricReports:row.lyric_reports,timingReports:row.timing_reports};
    const kept=entry.keptTiming+entry.keptWords;
    return {...entry,keptRate:entry.shown?Math.round(kept/entry.shown*1000)/1000:null,reasons:feedbackReasons(entry,limits)};
  });
  documents.sort((a,b)=>(b.reasons.length>0)-(a.reasons.length>0)||(b.keptRate??0)-(a.keptRate??0)||a.documentID.localeCompare(b.documentID));
  return {thresholds:limits,investigate:documents.filter(row=>row.reasons.length).length,documents:documents.slice(0,limit)};
}
