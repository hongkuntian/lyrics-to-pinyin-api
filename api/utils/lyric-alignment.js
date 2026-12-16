import {normalizeRecordingText} from './recording-match.js';

// Offsets are Unicode characters, not UTF-16 units. Written variants of the
// same second-person pronoun can differ throughout a Mandarin transcript.
// Fold them only for this comparison, never in a provider sheet or credit.
function sheet(lines,lineReference) {
 const words=[],starts=new Map(),rows=[];
 for(const line of lines) {
  const normalized=normalizeRecordingText(line.text);
  const text=lineReference?normalized.replaceAll('妳','你'):normalized;
  if(!text)continue;
  starts.set(words.length,line.timestamp);
  rows.push(text);
  for(const ch of text)words.push(ch);
 }
 return {words,starts,rows};
}

// Banded Levenshtein distance. Keep the path so a missing syllable cannot
// shift every following line. Never use the timestamps to choose a path.
function align(a,b) {
 const n=a.length,m=b.length,limit=Math.min(32,Math.floor(Math.min(n,m)*.05));
 if(!limit||Math.abs(n-m)>limit||Math.max(n,m)>8192)return null;
 const width=2*limit+1,cost=new Uint16Array((n+1)*width);
 const at=(i,j)=>i*width+j-i+limit;
 const get=(i,j)=>Math.abs(i-j)>limit?limit+1:cost[at(i,j)];
 for(let i=0;i<=n;i++) {
  for(let j=Math.max(0,i-limit);j<=Math.min(m,i+limit);j++) {
   cost[at(i,j)]=!i||!j?i+j:Math.min(
    get(i-1,j-1)+Number(a[i-1]!==b[j-1]),get(i-1,j)+1,get(i,j-1)+1);
  }
 }
 if(get(n,m)>limit)return null;
 const left=new Uint8Array(n),right=new Uint8Array(m);
 let i=n,j=m,run=0;
 while(i||j) {
  if(i&&j&&a[i-1]===b[j-1]) {
   left[--i]=right[--j]=1;
   run=0;
   continue;
  }
  // Allow small local edits, never a missing phrase.
  if(++run>2)return null;
  const previous=get(i,j)-1;
  if(i&&j&&get(i-1,j-1)===previous){i--;j--;}
  else if(i&&get(i-1,j)===previous)i--;
  else j--;
 }
 return [left,right];
}

// Place each line at its first surviving character in the common sequence.
// An entire omitted or added line would otherwise disappear from the test.
function clock({words,starts},matches) {
 const times=new Map();
 let position=0,last=-1;
 for(let i=0;i<words.length;i++) {
  if(starts.has(i)) {
   if(position===last)return null;
   last=position;
   if(Number.isFinite(starts.get(i)))times.set(position,starts.get(i));
  }
  position+=matches?matches[i]:1;
 }
 return position===last?null:{times,length:position};
}

export function agreesWithTimedWords(primary,alternate,{lineReference=false}={}) {
 const flexible=lineReference&&!primary.some(line=>line.vocalTiming);
 const a=sheet(primary,flexible),b=sheet(alternate,flexible);
 if(!a.words.length||!b.words.length)return false;
 let matches;
 if(a.words.length!==b.words.length||a.words.some((ch,i)=>ch!==b.words[i])) {
  if(!flexible)return false;
  matches=align(a.words,b.words);
  if(!matches)return false;
  // Two nearly identical verses can trade places for just two edits.
  // A permutation of the same lines is not a transcription difference.
  if(a.rows.length===b.rows.length) {
   const left=a.rows.sort(),right=b.rows.sort();
   if(left.every((text,i)=>text===right[i]))return false;
  }
 }
 const x=clock(a,matches?.[0]),y=clock(b,matches?.[1]);
 if(!x||!y)return false;
 const shared=[...x.times.keys()].filter(k=>y.times.has(k));
 if(shared.length<8||shared[0]!==0||shared.at(-1)<x.length*.75)return false;
 const errors=shared.map(k=>Math.abs(x.times.get(k)-y.times.get(k))).sort((a,b)=>a-b);
 return errors[flexible?Math.ceil(errors.length*.95)-1:errors.length-1]<=2&&errors[Math.ceil(errors.length*.9)-1]<=1;
}

// These comparisons are only for a line-only LRCLIB reference after the
// ordinary alignment failed. No projection becomes a provider's lyrics.
function withoutHeadings(lines) {
 const marks=lines.map(l=>l.text.normalize('NFKC').trim()
  .match(/^([\p{Script=Han}a-z]{2,10}(?:\+[\p{Script=Han}a-z]{2,10})?)\s*:$/iu)?.[1].toLowerCase());
 const pairs=marks.filter(m=>m?.includes('+'));
 if(pairs.length<2||new Set(pairs).size!==1)return null;
 const [x,y]=pairs[0].split('+');
 if(x===y||!marks.includes(x)||!marks.includes(y)||marks.some(m=>m&&m!==x&&m!==y&&m!==pairs[0]))return null;
 const kept=lines.filter((_,i)=>!marks[i]);
 return kept.length>=lines.length*.85?kept:null;
}

const near=(a,b)=>Number.isFinite(a.timestamp)&&Number.isFinite(b.timestamp)&&Math.abs(a.timestamp-b.timestamp)<=1;
function onlyMissingSounds(lines,timed) {
 const words=lines.map(l=>normalizeRecordingText(l.text));
 const keep=words.map(w=>!/^(?:oh|ooh|whoo|yeah)+$/.test(w));
 const kept=lines.filter((_,i)=>keep[i]);
 if(kept.length===lines.length||kept.length<8||kept.length<lines.length*.8)return false;
 const main=words.filter((_,i)=>keep[i]).join('');
 return /\p{Script=Han}/u.test(main)&&main.length>=words.join('').length*.8
  &&agreesWithTimedWords(kept,timed);
}

// Within one row only. Require the line with one copy to be identical
// on both independent providers and the surrounding clocks to agree.
function collapseRepeat(lines,timed,other) {
 if(lines.length!==timed.length||other?.length!==lines.length)return null;
 let changed;
 for(let i=1;i<lines.length-1;i++) {
  const row=Array.from(normalizeRecordingText(lines[i].text));
  const single=normalizeRecordingText(timed[i].text);
  const n=row.length-Array.from(single).length;
  if(n<3||n>8||row.length<2*n+3||row.length>256||single!==normalizeRecordingText(other[i].text))continue;
  if(![i-1,i,i+1].every(j=>near(lines[j],timed[j])&&near(lines[j],other[j])))continue;
  for(let j=0;j<=row.length-2*n;j++) {
   const phrase=row.slice(j,j+n).join('');
   if(!/^\p{Script=Han}+$/u.test(phrase)||phrase!==row.slice(j+n,j+2*n).join(''))continue;
   if(single.indexOf(phrase)!==single.lastIndexOf(phrase)||row.toSpliced(j,n).join('')!==single)continue;
   if(changed)return null;
   changed=lines.with(i,{...lines[i],text:single});
   break;
  }
 }
 return changed;
}

export function agreesAfterReferenceCheck(lines,timed,other) {
 if([lines,timed,other].some(rows=>rows&&rows.reduce((n,l)=>n+Array.from(l.text).length,0)>8192))return false;
 const unlabelled=withoutHeadings(lines);
 if(unlabelled)return agreesWithTimedWords(unlabelled,timed,{lineReference:true});
 if(onlyMissingSounds(lines,timed))return true;
 const collapsed=collapseRepeat(lines,timed,other);
 return !!collapsed&&agreesWithTimedWords(collapsed,timed,{lineReference:true});
}
