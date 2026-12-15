import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceFeedbackEvent,feedbackDocument,feedbackReasons,SOURCE_FEEDBACK_THRESHOLDS} from '../../api/utils/song-library/source-feedback.js';

// Contract: SONG_LIBRARY.md, "Lyric source feedback".
const documentID='a'.repeat(64),sourceHash='b'.repeat(64);
const invalid={code:'invalid_request',status:400};

test('an event is exactly one of shown or a kept change for one well-formed document',()=>{
  assert.deepEqual(sourceFeedbackEvent({documentID,sourceHash,shown:true}),{documentID,sourceHash,shown:1,keptTiming:0,keptWords:0});
  assert.deepEqual(sourceFeedbackEvent({documentID,sourceHash,kept:'timing'}),{documentID,sourceHash,shown:0,keptTiming:1,keptWords:0});
  assert.deepEqual(sourceFeedbackEvent({documentID,sourceHash,kept:'words'}),{documentID,sourceHash,shown:0,keptTiming:0,keptWords:1});
  for(const input of [{documentID,sourceHash},{documentID,sourceHash,shown:true,kept:'words'},{documentID,sourceHash,shown:false},{documentID,sourceHash,shown:'true'},
    {documentID,sourceHash,shown:1},{documentID,sourceHash,kept:'both'},{documentID,sourceHash,kept:['words']},{documentID,sourceHash,kept:null},
    {documentID,sourceHash,kept:'Words'},{documentID:documentID.toUpperCase(),sourceHash,shown:true},{documentID:'a'.repeat(63),sourceHash,shown:true},
    {documentID:7,sourceHash,shown:true},{sourceHash,shown:true},{documentID,shown:true},{documentID,sourceHash:'',shown:true},
    {documentID,sourceHash:'c'.repeat(129),shown:true},{documentID,sourceHash:7,kept:'timing'}])
    assert.throws(()=>sourceFeedbackEvent(input),invalid,JSON.stringify(input).slice(0,90));
});

test('only a public automatic document with the same content takes totals; a selected source reads as absent',()=>{
  const event=sourceFeedbackEvent({documentID,sourceHash,shown:true}),doc={id:documentID,sourceHash};
  assert.equal(feedbackDocument(doc,event),doc);
  for(const missing of [null,undefined,{...doc,selectedSourceCapsule:{provider:'lrclib'}},{...doc,selectedSource:{provider:'qq'}}])
    assert.throws(()=>feedbackDocument(missing,event),{code:'document_not_found',status:404});
  assert.throws(()=>feedbackDocument({...doc,sourceHash:'c'.repeat(64)},event),{code:'source_changed',status:409});
});

test('a document stands out on an elevated kept rate, or on kept choices that reports agree with',()=>{
  assert.deepEqual(SOURCE_FEEDBACK_THRESHOLDS,{minimumShown:20,keptRate:0.1,minimumKept:3});
  const row=(shown,keptTiming,keptWords,lyricReports=0,timingReports=0)=>({shown,keptTiming,keptWords,lyricReports,timingReports});
  assert.deepEqual(feedbackReasons(row(20,1,1)),['elevated_kept_rate']);
  assert.deepEqual(feedbackReasons(row(19,5,5)),[]);
  assert.deepEqual(feedbackReasons(row(40,2,1)),[]);
  assert.deepEqual(feedbackReasons(row(4,2,1,0,1)),['kept_with_reports']);
  assert.deepEqual(feedbackReasons(row(4,1,1,2,0)),[]);
  assert.deepEqual(feedbackReasons(row(30,0,3,1,0)),['elevated_kept_rate','kept_with_reports']);
  assert.deepEqual(feedbackReasons(row(10,1,0),{minimumShown:10}),['elevated_kept_rate']);
  for(const options of [{minimumShown:0},{keptRate:0},{keptRate:1.5},{minimumKept:1.5},{keptRate:'0.1'}])
    assert.throws(()=>feedbackReasons(row(1,1,1),options),/invalid_feedback_thresholds/,JSON.stringify(options));
});
