// QQ QRC and Kugou KRC store word cues as integer milliseconds. Both providers
// can overlap adjacent words by exactly one millisecond, and can end a row one
// millisecond before its final measured word. Join only those boundaries at the
// supplied values: an overlapping word ends at the next supplied start when
// starts strictly increase, and the row envelope takes the final word's end.
// Callers keep the raw intervals in their source revision. Larger overlaps,
// reversed starts and overruns are left as supplied, so the shared validator
// still rejects them. Segments are [utf16Start, utf16Length, text, startMS, endMS].
export function joinMillisecondBoundaries(segments,integerSegments,rowEndMS) {
 for(let i=0;i<segments.length-1;i++) {
  const a=integerSegments[i],b=integerSegments[i+1];
  if(a[4]===b[3]+1&&a[3]<b[3])segments[i].end=b[3]/1000;
 }
 const finalEnd=integerSegments.at(-1)?.[4];
 return finalEnd===rowEndMS+1?finalEnd:rowEndMS;
}
