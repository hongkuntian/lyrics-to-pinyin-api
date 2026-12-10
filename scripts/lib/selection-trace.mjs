// Stand-in for api/utils/lyric-selection.js under provider-hooks.mjs. Every
// pairwise choice the production path makes is reported to the active
// diagnosis; the decision itself is always the real module's.
import * as selection from '../../api/utils/lyric-selection.js';
export * from '../../api/utils/lyric-selection.js';

export const SELECTION_TRACE=Symbol.for('lyrica.selectionTrace');
const report=(kind,current,candidate,selected)=>{
 const sink=globalThis[SELECTION_TRACE]?.();
 if(sink)try{sink({kind,current,candidate,selected,caller:callerOf(new Error().stack)});}catch{}
};
function callerOf(stack='') {
 for(const line of stack.split('\n').slice(3)) {
  const match=/\/(api\/[^:)]+):(\d+)/.exec(line);
  if(match&&!match[1].endsWith('lyric-selection.js'))return `${match[1]}:${match[2]}`;
 }
 return null;
}
export function chooseLyricCandidate(current,candidate) {
 const selected=selection.chooseLyricCandidate(current,candidate);
 report('line',current,candidate,selected);
 return selected;
}
export function chooseMeasuredLyricCandidate(current,candidate) {
 const selected=selection.chooseMeasuredLyricCandidate(current,candidate);
 report('measured',current,candidate,selected);
 return selected;
}
