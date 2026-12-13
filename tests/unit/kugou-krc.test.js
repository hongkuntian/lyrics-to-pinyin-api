import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {decodeKRC,parseKRC} from '../../api/utils/kugou-krc.js';
import {validVocalTiming} from '../../api/utils/vocal-timing.js';
import {encodeKRC} from '../helpers/kugou-krc.js';

const key=Buffer.from([64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105]);
const good='[ar:Invented Singer]\n[ti:Invented Song]\n[offset:0]\n[10000,2000]<0,0,0>!<0,500,9>你 <750,500,0>😀<1250,750,0>e\u0301\n[60000,2000]<0,1000,0>Invented <1000,1000,0>sky\n[120000,1000]Line without cues';
const parse=(raw=good,extra={})=>parseKRC(raw,{songId:'42',duration:240,...extra});

test('KRC container uses bounded base64, public format codec, inflate, and strict UTF8',()=>{
 assert.equal(decodeKRC(encodeKRC(good)),good);
 for(const input of ['@@@=',Buffer.from('wrong magic').toString('base64'),Buffer.from('krc1bad deflate').toString('base64'),encodeKRC('x'.repeat(524289)),encodeKRC('\u0000')])assert.equal(decodeKRC(input),null);
 const compressed=deflateSync(Buffer.from([0xc3,0x28]));
 assert.equal(decodeKRC(Buffer.concat([Buffer.from('krc1'),Buffer.from(compressed.map((b,i)=>b^key[i%16]))]).toString('base64')),null);
});
test('KRC token offsets are relative to their source line and preserve Unicode, gaps, and zero-duration text',()=>{
 const result=parse(),line=result.lines[0];
 assert.equal(line.text,'!你 😀e\u0301');assert.equal(line.timestamp,10);
 assert.deepEqual(line.vocalTiming,{end:12,segments:[
  {utf16Start:1,utf16Length:2,text:'你 ',start:10,end:10.5},
  {utf16Start:3,utf16Length:2,text:'😀',start:10.75,end:11.25},
  {utf16Start:5,utf16Length:2,text:'e\u0301',start:11.25,end:12}]});
 assert.equal(validVocalTiming(line,{duration:240}),true);
 assert.equal(result.lines[2].vocalTiming,undefined);assert.equal(result.timingSource.source,'kugou:42:krc');
 assert.match(result.timingSource.revision,/^[a-f0-9]{64}$/);
 assert.equal(result.timingSource.revision,parse(good.replace(',9>',',7>')).timingSource.revision);
 assert.notEqual(result.timingSource.revision,parse(good.replace('750,500','750,450')).timingSource.revision);
});
test('decoded rows with invalid optional cues stay readable without manufactured durations',()=>{
 for(const body of ['<0,700,0>a<500,500,0>b','<-1,500,0>text','<0,1100,0>text','<0,-1,0>text','<0,x,0>text',
  '<0,500,0>e<500,500,0>\u0301','<0,500,0>👩<500,500,0>\u200d🚀','<0,0,0>zero']){
  const value=parse('[1000,1000]'+body);assert.ok(value?.lines[0].text,body);assert.equal(value.lines[0].vocalTiming,undefined,body);
 }
});
test('unknown rows, malformed markers, bounds, and unsupported global offsets reject the whole edition',()=>{
 for(const raw of [good+'\nunknown row',good+'\n[broken]','[offset:100]\n'+good,'[240000,1000]<0,1000,0>late',
  good+'\n[0,1000]<0,1000,0>backward','[0,1000]<0,500>lost','[0,1000]<0,1000,0>\ud800',
  '[0,1000]<0,1000,0>'+('x'.repeat(2001)),Array(251).fill('[0,1000]<0,1000,0>x').join('\n'),
  '[0,1000]'+Array(1025).fill('<0,0,0>x').join(''),'x'.repeat(524289)])assert.equal(parse(raw),null,raw.slice(0,60));
 assert.equal(parse(good,{songId:'other'}),null);assert.equal(parse(good,{duration:Infinity}),null);
});
test('source credits do not change sung-row timing revision and source IDs do',()=>{
 assert.equal(parse().timingSource.revision,parse(good.replace('Invented Singer','Another credit')).timingSource.revision);
 assert.notEqual(parse().timingSource.revision,parse(good,{songId:'43'}).timingSource.revision);
});
test('Kugou literal quote escapes are normalized before cue offsets and revisions are built',()=>{
 const escaped=parse('[1000,2000]<0,1000,0>\\"Invented\\"<1000,1000,0> sky\\path');
 const literal=parse('[1000,2000]<0,1000,0>"Invented"<1000,1000,0> sky\\path');
 assert.equal(escaped.lines[0].text,'"Invented" sky\\path');
 assert.deepEqual(escaped,literal);assert.equal(validVocalTiming(escaped.lines[0],{duration:240}),true);
 assert.equal(escaped.lines[0].vocalTiming.segments[1].utf16Start,10);
});
// Row shapes from a reported Kugou edition (timings kept, text replaced):
// one-millisecond overlaps between adjacent words and a final word that ends
// one millisecond past its row. Each used to drop every cue of its row.
test('one-millisecond Kugou word overlaps keep the row cues at the next supplied start',()=>{
 const overlap='[21821,3086]<0,182,0>a<182,180,0>b<362,180,0>c<542,180,0> <721,241,0>d<963,440,0>e<1403,360,0>f<1762,281,0>g<2043,361,0>h<2403,682,0>i';
 const line=parse(overlap).lines[0];
 assert.ok(line.vocalTiming,'row keeps its cues');
 assert.equal(validVocalTiming(line,{duration:240}),true);
 assert.equal(line.vocalTiming.segments.length,10);
 assert.deepEqual(line.vocalTiming.segments.slice(3,5).map(s=>[s.text,s.start,s.end]),[[' ',22.363,22.542],['d',22.542,22.783]]);
 const exact=parse(overlap.replace('<542,180,0>','<542,179,0>'));
 assert.deepEqual(parse(overlap).lines,exact.lines);
 assert.notEqual(parse(overlap).timingSource.revision,exact.timingSource.revision);
});
test('a final Kugou word one millisecond past its row extends only the row envelope',()=>{
 const row='[110410,3525]<0,371,0>a<371,233,0>b<604,300,0>c<904,393,0>d<1297,211,0>e<1508,211,0> <1719,464,0>f<2183,449,0>g<2632,894,0>h';
 const result=parse(row),line=result.lines[0];
 assert.equal(line.vocalTiming.end,113.936);assert.equal(line.vocalTiming.segments.at(-1).end,113.936);
 assert.equal(validVocalTiming(line,{duration:240}),true);
 const exact=parse(row.replace('[110410,3525]','[110410,3526]'));
 assert.deepEqual(result.lines,exact.lines);assert.notEqual(result.timingSource.revision,exact.timingSource.revision);
 assert.equal(parseKRC('[9000,1000]<0,1001,0>A',{songId:'42',duration:10}).lines[0].vocalTiming,undefined);
});
// The app keys saved timing offsets on this revision: sheets whose cues the
// boundary rule does not touch must keep the revision they had before it.
test('Kugou sheets without one-millisecond boundaries keep their earlier timing revision',()=>{
 assert.equal(parse().timingSource.revision,'e49e54f0bbe81166d61c734ffc0a0f47caaee2a1ed7b9cd2e5dcf87b56043062');
});
test('Kugou boundary joining skips zero-duration spaces and leaves exact rows untouched',()=>{
 const row='[50537,3399]<0,312,0>a<312,272,0>b<584,255,0>c<839,400,0>d<1239,633,0>e<1872,0,0> <1872,208,0>f<2080,234,0>g<2314,230,0>h<2544,207,0>i<2751,232,0>j<2983,416,0>k';
 const line=parse(row).lines[0];
 assert.equal(line.text,'abcde fghijk');assert.equal(line.vocalTiming.end,53.936);
 assert.deepEqual(line.vocalTiming.segments.map(s=>[s.start,s.end]),[[50.537,50.849],[50.849,51.121],[51.121,51.376],[51.376,51.776],[51.776,52.409],
  [52.409,52.617],[52.617,52.851],[52.851,53.081],[53.081,53.288],[53.288,53.52],[53.52,53.936]]);
});
test('Kugou boundary joining cannot rescue larger overlaps, reversed starts, collapsed intervals, larger overruns or broken graphemes',()=>{
 for(const row of [
  '[1000,1000]<0,502,0>A<500,500,0>B',
  '[1000,1000]<500,100,0>A<400,100,0>B',
  '[1000,1000]<0,1,0>A<0,50,0>B',
  '[1000,1000]<0,501,0>e<500,500,0>́',
  '[1000,1000]<0,500,0>A<500,502,0>B',
  '[1000,1000]<0,501,0>A<500,501,0>B<1000,2,0>C',
 ])assert.equal(parse(row).lines[0].vocalTiming,undefined,row);
});
test('a whole sheet of one-millisecond Kugou boundaries keeps every row measured',()=>{
 const rows=['[12135,5000]<0,500,0>a<499,501,0>b<1000,4001,0>c','[17636,4000]<0,1001,0>d<1000,1000,0>e<2000,2001,0>f','[21821,3086]<0,1543,0>g<1542,1544,0>h'];
 const result=parse(rows.join('\n'));
 assert.equal(result.lines.length,3);assert.ok(result.lines.every(l=>l.vocalTiming&&validVocalTiming(l,{duration:240})));
});
