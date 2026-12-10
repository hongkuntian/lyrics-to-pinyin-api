// diagnose-song --refresh writes production data, so it only runs from the
// deployed commit with production credentials present.
import test from 'node:test';
import assert from 'node:assert/strict';
import {refusal} from '../../scripts/lib/song-refresh.mjs';

const env={LYRICA_LIBRARY_DATABASE_URL:'postgres://unit',LYRICA_CACHE_KV_REST_API_URL:'https://kv.unit',LYRICA_CACHE_KV_REST_API_TOKEN:'t'};
const deployed={sha:'a'.repeat(40)};

test('refresh runs only from the clean deployed commit',()=>{
 assert.equal(refusal({env,head:'a'.repeat(40),dirty:false,deployed}),null);
 assert.match(refusal({env,head:'b'.repeat(40),dirty:false,deployed}),/not the deployed production commit/);
 assert.match(refusal({env,head:'a'.repeat(40),dirty:true,deployed}),/tracked changes/);
 assert.match(refusal({env,head:'a'.repeat(40),dirty:false,deployed:{sha:null,error:'GitHub HTTP 403'}}),/deployed production commit is unknown/);
 assert.match(refusal({env:{},head:'a'.repeat(40),dirty:false,deployed}),/no library database/);
});
