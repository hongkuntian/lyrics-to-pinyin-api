import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {providerToken,sendAPNs,createAPNsSender} from '../../api/utils/live-lyrics/apns.js';
import {validatePush} from '../../api/utils/live-lyrics/relay.js';
import {pushBody,pushTime} from '../helpers/live-lyrics.js';
import {readFileSync} from 'node:fs';

test('APNs JWT uses P-256 ES256, a Unix issue time and the intended team',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const token=providerToken({teamID:'9ESZX68J8U',keyID:'TESTKEY123',privateKey:privateKey.export({type:'pkcs8',format:'pem'}).replaceAll('\n','\\n')},pushTime);
  const [header,payload,signature]=token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'ES256',kid:'TESTKEY123'});
  assert.deepEqual(JSON.parse(Buffer.from(payload,'base64url')),{iss:'9ESZX68J8U',iat:pushTime/1000});
  assert.equal(Buffer.from(signature,'base64url').length,64);
  assert.equal(verify('sha256',Buffer.from(`${header}.${payload}`),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')),true);
});
test('push validation preserves default Swift Codable dates and rejects stale or malformed state',()=>{
  const valid=pushBody();assert.equal(validatePush(valid,pushTime).observed,pushTime/1000);
  for(const mutate of [b=>b.extra=true,b=>b.token='no',b=>b.environment='unknown',b=>b.state.extra=true,
    b=>b.state.progress=1,b=>b.state.playing='true',b=>b.state.part=1,b=>b.state.sequence=0,
    b=>b.state.original='字'.repeat(300),b=>b.state.observedAt='2026-10-03',b=>b.state.observedAt+=3]) {
    const b=structuredClone(valid);mutate(b);assert.throws(()=>validatePush(b,pushTime),{code:'invalid_request'});
  }
  assert.throws(()=>validatePush(valid,pushTime+8000),{code:'push_observation_expired'});
});
test('push validation accepts the lines around the sung one and bounds each of them',()=>{
  const valid=pushBody();
  Object.assign(valid.state,{previousOriginal:'你说过会回来',nextOriginal:'灯一盏一盏亮',laterOriginals:['夜慢慢变长','等你'],lineIndex:3});
  assert.deepEqual(validatePush(valid,pushTime).state,valid.state);
  // A song's opening is keyed just before its first line; an earlier build sends none of these.
  for(const mutate of [b=>b.state.lineIndex=-1,b=>delete b.state.previousOriginal,b=>b.state.laterOriginals=[],
    b=>{delete b.state.laterOriginals;delete b.state.lineIndex;}]) {
    const b=structuredClone(valid);mutate(b);assert.equal(validatePush(b,pushTime).observed,pushTime/1000);
  }
  for(const mutate of [b=>b.state.previousOriginal='字'.repeat(90),b=>b.state.previousOriginal=1,
    b=>b.state.laterOriginals='等你',b=>b.state.laterOriginals=['一','二','三'],b=>b.state.laterOriginals=['字'.repeat(90)],
    b=>b.state.laterOriginals=[1],b=>b.state.lineIndex=-2,b=>b.state.lineIndex=1.5,b=>b.state.lineIndex='3',
    b=>b.state.lineIndex=100001,b=>b.state.followingOriginals=[]]) {
    const b=structuredClone(valid);mutate(b);assert.throws(()=>validatePush(b,pushTime),{code:'invalid_request'});
  }
});
test('push validation accepts neighbour reading aids and a compact anchor, and bounds each of them',()=>{
  const valid=pushBody();
  Object.assign(valid.state,{previousOriginal:'你说过会回来',previousReadings:['nǐ','shuō','guò','huì','huí','lái'],
    previousTranslation:'You said you would come back',laterOriginals:['夜慢慢变长','等你'],
    laterReadings:[['yè','màn','màn','biàn','cháng'],['děng','nǐ']],laterTranslations:['The night grows long','Waiting for you'],
    lineIndex:3,compactAnchor:4});
  assert.deepEqual(validatePush(valid,pushTime).state,valid.state);
  // Every new field is optional, and the edges of each bound are accepted.
  for(const mutate of [b=>{for(const k of ['previousReadings','previousTranslation','laterReadings','laterTranslations','compactAnchor'])delete b.state[k];},
    b=>b.state.previousReadings=[],b=>b.state.laterReadings=[],b=>b.state.laterTranslations=[],b=>b.state.compactAnchor=1,
    b=>b.state.compactAnchor=999,b=>b.state.previousReadings=Array(256).fill('a'),b=>b.state.previousReadings=['a'.repeat(128)],
    b=>b.state.laterReadings=[[],[],[]],b=>b.state.laterTranslations=['','',''],b=>b.state.previousTranslation='a'.repeat(398)]) {
    const b=structuredClone(valid);mutate(b);assert.equal(validatePush(b,pushTime).observed,pushTime/1000);
  }
  for(const mutate of [b=>b.state.previousReadings='nǐ',b=>b.state.previousReadings=Array(257).fill('a'),
    b=>b.state.previousReadings=['a'.repeat(129)],b=>b.state.previousReadings=[1],b=>b.state.previousTranslation=1,
    b=>b.state.previousTranslation='a'.repeat(399),b=>b.state.previousTranslation='"'.repeat(200),
    b=>b.state.laterReadings=['yè'],b=>b.state.laterReadings=[[],[],[],[]],b=>b.state.laterReadings=[['a'.repeat(129)]],
    b=>b.state.laterReadings=[Array(257).fill('a')],b=>b.state.laterTranslations='等你',b=>b.state.laterTranslations=['','','',''],
    b=>b.state.laterTranslations=['a'.repeat(399)],b=>b.state.laterTranslations=[1],b=>b.state.compactAnchor=0,
    b=>b.state.compactAnchor=1000,b=>b.state.compactAnchor=1.5,b=>b.state.compactAnchor='4',b=>b.state.compactAnchor=-1]) {
    const b=structuredClone(valid);mutate(b);assert.throws(()=>validatePush(b,pushTime),{code:'invalid_request'});
  }
});
test('a compact step must name its page, and only the compact reason is new',()=>{
  const step=pushBody();step.reason='compact';step.state.compactAnchor=4;
  assert.equal(validatePush(step,pushTime).reason,'compact');
  // A line may carry an anchor too: the card it draws keeps the page the app has reached.
  for(const reason of ['content','progress','heartbeat']){const b=structuredClone(step);b.reason=reason;assert.equal(validatePush(b,pushTime).reason,reason);}
  const bare=structuredClone(step);delete bare.state.compactAnchor;
  assert.throws(()=>validatePush(bare,pushTime),{code:'invalid_request'});
  const unknown=structuredClone(step);unknown.reason='page';
  assert.throws(()=>validatePush(unknown,pushTime),{code:'invalid_request'});
});
test('the app\'s fullest push, as Swift encodes it, is accepted whole',()=>{
  // Written by LyricaTests/LiveLyricsPushTests.swift theFullestPushMatchesTheRelaysFixture; keep both copies identical.
  const fixture=JSON.parse(readFileSync(new URL('../fixtures/live-lyrics-fullest-push.json',import.meta.url),'utf8'));
  for(const key of ['previousOriginal','laterOriginals','lineIndex','previousReadings','previousTranslation','laterReadings','laterTranslations','compactAnchor','artwork'])
    assert.ok(fixture.state[key]!=null,key);
  const accepted=validatePush(fixture,pushTime);
  assert.equal(accepted.reason,'compact');assert.equal(accepted.observed,pushTime/1000);
  assert.deepEqual(accepted.state,fixture.state);
  const bytes=Buffer.byteLength(JSON.stringify(fixture.state));
  assert.ok(bytes>3200&&bytes<3500,String(bytes));
  for(const reason of ['content','progress','heartbeat']){const b=structuredClone(fixture);b.reason=reason;assert.equal(validatePush(b,pushTime).reason,reason);}
});
test('HTTP/2 delivery chooses the correct environment, topic, priority and zero expiry',async()=>{
  for(const environment of ['development','production']) for(const bundleID of ['com.hongkuntian.Lyrica.Debug','com.hongkuntian.Lyrica']) {
    let host,headers,body,closed=false;
    const stream=new EventEmitter();stream.setEncoding=()=>{};stream.close=()=>{};
    stream.end=value=>{body=JSON.parse(value);queueMicrotask(()=>{stream.emit('response',{':status':200});stream.emit('end');});};
    const session=new EventEmitter();session.request=value=>{headers=value;return stream;};session.close=()=>{closed=true;};session.destroy=()=>{};
    const input={bundleID,environment,token:'ab'.repeat(32),jwt:'fixture-jwt',priority:5,payload:{aps:{event:'update'}}};
    assert.deepEqual(await sendAPNs(input,value=>{host=value;return session;}),{status:200,reason:undefined});
    assert.equal(host,environment==='development'?'https://api.sandbox.push.apple.com':'https://api.push.apple.com');
    assert.equal(headers['apns-topic'],bundleID+'.push-type.liveactivity');
    assert.equal(headers['apns-push-type'],'liveactivity');assert.equal(headers['apns-priority'],'5');assert.equal(headers['apns-expiration'],'0');
    assert.deepEqual(body,input.payload);assert.equal(closed,true);
  }
  for(const bundleID of [undefined,'com.unrelated.app','com.hongkuntian.musicromanization','com.hongkuntian.Lyrica\r\ninjected']) {
    assert.throws(()=>sendAPNs({bundleID},()=>{throw Error('unexpected transport');}),{code:'app_access_revoked'});
  }
});
test('APNs errors are bounded and invalid activity tokens are distinguished from credentials',async()=>{
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const env={LYRICA_APNS_TEAM_ID:'9ESZX68J8U',LYRICA_APNS_KEY_ID:'TESTKEY123',LYRICA_APNS_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'})};
  for(const [result,code] of [[{status:410,reason:'Unregistered'},'push_token_invalid'],[{status:403},'push_credentials_rejected'],[{status:429},'push_rate_limited'],[{status:500},'push_unavailable']]) {
    const send=createAPNsSender({env,send:async()=>result});await assert.rejects(()=>send({}),{code});
  }
  // APNs' own throttling is told apart from the relay's one push a second.
  await assert.rejects(()=>createAPNsSender({env,send:async()=>({status:429})})({}),{code:'push_rate_limited',detail:'apns'});
  const send=createAPNsSender({env:{},send:async()=>{throw Error('should not send');}});
  await assert.rejects(()=>send({}),{code:'push_not_configured'});
});
test('WidgetKit push derives an allowlisted topic from configured app identity and keeps legacy default unchanged',async()=>{
 let headers,body;
 const stream=new EventEmitter();stream.setEncoding=()=>{};stream.close=()=>{};
 stream.end=value=>{body=JSON.parse(value);queueMicrotask(()=>{stream.emit('response',{':status':200});stream.emit('end');});};
 const session=new EventEmitter();session.request=value=>{headers=value;return stream;};session.close=()=>{};session.destroy=()=>{};
 await sendAPNs({bundleID:'com.hongkuntian.Lyrica',environment:'development',token:'ab'.repeat(32),jwt:'fixture',priority:5,pushType:'widgets',payload:{aps:{'content-changed':true}}},()=>session);
 assert.equal(headers['apns-topic'],'com.hongkuntian.Lyrica.push-type.widgets');assert.equal(headers['apns-push-type'],'widgets');assert.deepEqual(body,{aps:{'content-changed':true}});
 for(const pushType of ['alert','widgets\r\ninjected','com.other.topic'])assert.throws(()=>sendAPNs({bundleID:'com.hongkuntian.Lyrica',pushType},()=>{throw Error('unexpected');}),{code:'invalid_request'});
});
