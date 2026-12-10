// Parser and transport errors quote the body they failed on; diagnose-song
// reports what failed without the quoted text (scripts/lib/song-diagnosis.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {scrubMessage,describeError} from '../../scripts/lib/song-diagnosis.mjs';

const line='夜里的风吹散了你的名字';
const parseError=text=>{try{JSON.parse(text);}catch(error){return error;}};

test('JSON parse errors keep what failed, not the text they quote',()=>{
 for(const text of [line,`${line} ${'x'.repeat(40)}`,`<p>"${line}"</p>`,`{"lyric":"${line}"} trailing`]) {
  const error=parseError(text),message=scrubMessage(error.message);
  assert.ok(!message.includes(line.slice(1,4)),`${error.message} → ${message}`);
  assert.match(message,/not valid JSON|JSON at position/);
 }
});

test('node-fetch body errors keep the address, not the reason text',()=>{
 const cause=parseError(`${line}!`);
 const error=Object.assign(new Error(`invalid json response body at https://lrclib.net/api/get?id=1 reason: ${cause.message}`),{type:'invalid-json',reason:`reason: ${cause.message}`});
 assert.equal(scrubMessage(error.message),'invalid json response body at https://lrclib.net/api/get?id=1 reason: unparseable body (text withheld)');
 const described=describeError(error);
 assert.equal(described.code,'invalid-json');
 assert.ok(!JSON.stringify(described).includes(line.slice(1,4)),JSON.stringify(described));
});

test('other messages pass through unchanged',()=>{
 for(const message of ['request to https://c.y.qq.com/ failed, reason: socket hang up','Unexpected end of JSON input','HTTP 500'])
  assert.equal(scrubMessage(message),message);
});
