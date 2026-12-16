import test from 'node:test';
import assert from 'node:assert/strict';
import {agreesWithTimedWords} from '../../api/utils/lyric-alignment.js';

const line=(a,b)=>agreesWithTimedWords(a,b,{lineReference:true});
const rows=Array.from({length:20},(_,i)=>({
 text:'你听'+String.fromCodePoint(0x20000+i)+'在唱风吹过山谷',timestamp:10+5*i
}));
const edit=(lines,k,text)=>lines.map((l,i)=>i===k?{...l,text}:l);

test('a line-only comparison realigns shared starts after short omissions, insertions and new line breaks',()=>{
 const shortened=edit(rows,3,rows[3].text.replace('风吹',''));
 const split=shortened.flatMap((l,i)=>i%3?[l]:[{...l,text:l.text.slice(0,4)},{text:l.text.slice(4),timestamp:l.timestamp+2}]);
 assert.ok(line(rows,split));
 assert.ok(line(split,rows));
 const balanced=edit(shortened,16,shortened[16].text+'啊啊');
 assert.ok(line(rows,balanced));
 assert.ok(!agreesWithTimedWords(rows,split));
 assert.ok(!line(rows.map((l,i)=>i?l:{...l,vocalTiming:{}}),split));
});

test('written second-person variants count only when comparing a line sheet against word timing',()=>{
 const variant=rows.map(l=>({...l,text:l.text.replace('你','妳')}));
 const original=structuredClone(variant);
 assert.ok(line(variant,rows));
 assert.ok(!agreesWithTimedWords(variant,rows));
 assert.deepEqual(variant,original);
 assert.ok(!line(rows.map(l=>({...l,text:l.text.replace('你','我')})),rows));
});

test('matching edits may not hide omitted lines, duplicated lines, moved passages or shifted starts',()=>{
 const swapped=rows.map((l,i)=>({...l,text:rows[i===4?5:i===5?4:i].text}));
 assert.ok(!line(rows,swapped));
 const short=rows.toSpliced(6,0,{timestamp:38,text:'啦'});
 assert.ok(!line(short,rows));
 assert.ok(!line(rows,short));
 const shortened=edit(rows,2,rows[2].text.slice(1));
 assert.ok(line(rows,shortened));
 assert.ok(!line(rows,shortened.toSpliced(8,1)));
 assert.ok(!line(rows,shortened.toSpliced(8,0,shortened[8])));
 assert.ok(!line(rows,shortened.toSpliced(9,3,...shortened.slice(9,12).reverse())));
 assert.ok(!line(rows,shortened.map((l,i)=>i>=8&&i<=14?{...l,timestamp:l.timestamp+4}:l)));
 assert.ok(!line(rows,shortened.map((l,i)=>i>13?{...l,timestamp:null}:l)));
 assert.ok(!line(rows,shortened.map((l,i)=>i===0?{...l,timestamp:null}:l)));
 assert.ok(!line(rows,shortened.slice(0,7)));
});

test('a long rewrite or excessive edit budget cannot pass even with identical timestamps',()=>{
 assert.ok(!line(rows,edit(rows,2,rows[2].text.replace('吹过山谷','一二三四'))));
 assert.ok(!line(rows,rows.map((l,i)=>({...l,text:i<11?l.text+'了':l.text}))));
 const large=rows.map(l=>({...l,text:l.text.repeat(1000)}));
 assert.ok(!line(large,edit(large,1,large[1].text+'啊')));
});

// Observed lengths and start times only. The two providers' script variants
// cannot be compared after independent lyric redaction, so synthesize the text.
test('如果可以 aligns a 35-line reference with 43 QQ rows',()=>{
 const reference=[
  [12,8,15,10,16,14,14,9,16,13,5,15,10,16,14,14,9,16,13,14,9,16,13,16,9,15,5,14,9,16,13,14,9,16,10],
  [14450,21020,26160,32500,39200,47350,52280,58490,63350,70940,76840,96440,102840,109580,117740,122610,129070,133720,141320,148240,154460,159270,166990,173380,182920,186620,194590,199480,205500,210400,218160,225130,231260,236120,243650]
 ];
 const alternate=[
  [12,8,15,10,9,7,14,14,9,11,5,13,3,15,10,9,7,14,14,9,11,5,13,14,9,11,5,13,6,10,9,5,15,14,9,11,5,13,14,9,11,5,10],
  [14401,21010,26140,32712,39188,44190,47211,52149,58500,63321,68035,70948,76980,96633,103042,109618,114564,117757,122589,128903,133762,138461,141365,148121,154546,159357,164157,166890,173312,176464,182953,186608,189299,199421,205704,210594,215373,218170,224980,231334,236217,240977,243734]
 ];
 const words=Array.from({length:437},(_,i)=>String.fromCodePoint(0x20000+i));
 for(const i of [0,24,41,44,58,82,102,110,120,136,153,156,170,194,214,222,232,261,280,343,363,371,387,410,427])words[i]='妳';
 const split=(chars,lengths,times)=>{
  let i=0;
  const lines=lengths.map((size,j)=>{
   const text=chars.slice(i,i+size).join('');
   i+=size;
   return {text,timestamp:times[j]/1000};
  });
  assert.equal(i,chars.length);
  return lines;
 };
 const a=split(words,...reference);
 const b=split(words.toSpliced(130,2).map(ch=>ch==='妳'?'你':ch),...alternate);
 assert.ok(line(a,b));
 assert.ok(!agreesWithTimedWords(a,b));
 assert.ok(!line(a,b.map((l,i)=>i>=18&&i<25?{...l,timestamp:l.timestamp+4}:l)));
});
