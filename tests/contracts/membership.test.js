import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {libraryDB} from '../helpers/library-db.js';
import {MembershipStore} from '../../api/utils/membership/store.js';
import {validateSchema} from './schema-validator.js';
const schema=JSON.parse(await readFile(new URL('../../contracts/membership.schema.json',import.meta.url),'utf8'));
test('membership responses keep account, allowances and actual capabilities in a versioned contract',async t=>{
 const f=await libraryDB();t.after(()=>f.db.close());const store=new MembershipStore(f.store.db);
 for(const kind of ['beta','guest']){
  await f.db.query('UPDATE library_users SET access_kind=$1 WHERE id=$2',[kind,'reader-a']);
  const value={version:1,...await store.snapshot('reader-a')};
  assert.deepEqual(validateSchema(schema,value),[]);
  assert.equal(value.account.kind,kind);assert.equal(value.capabilities.purchases,false);
  // Every account carries its own StoreKit appAccountToken.
  assert.match(value.account.appAccountToken,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(typeof value.liveLyricsIncluded,'boolean');
 }
 const value={version:1,...await store.snapshot('reader-a')};
 assert.equal(value.libraryTranslations.remaining,3);
 assert.ok(validateSchema(schema,{...value,tier:'lifetime'}).length);
 assert.ok(validateSchema(schema,{...value,tier:'plus'}).length);
 // Sign in with Apple accounts no longer exist; the token is never null.
 assert.ok(validateSchema(schema,{...value,account:{...value.account,kind:'apple'}}).length);
 assert.ok(validateSchema(schema,{...value,account:{...value.account,appAccountToken:null}}).length);
 const {liveLyricsIncluded,...missing}=value;assert.ok(validateSchema(schema,missing).length);
 // The shared allowance and its views for older builds.
 await (await import('../helpers/membership.js')).activateMembership(f.store.db,'reader-a');
 const pro={version:1,...await store.snapshot('reader-a')};
 assert.deepEqual(validateSchema(schema,pro),[]);
 assert.deepEqual({...pro.allowance,resetsAt:null},{limit:200,used:0,remaining:200,resetsAt:null,costs:{translation:4,fastTranslation:8,explanation:1,line:2,nearbyTwo:3,nearbyFive:4}});
 assert.deepEqual([pro.allowances.translation.limit,pro.allowances.study.limit],[50,200]);
 const {allowance,...older}=pro;assert.ok(validateSchema(schema,older).length);
 const {nearbyFive,...costs}=pro.allowance.costs;assert.ok(validateSchema(schema,{...pro,allowance:{...pro.allowance,costs}}).length);
 // With Fast withdrawn the snapshot leaves its cost out, which is how the app knows to hide the choice.
 const withdrawn={version:1,...await new MembershipStore(f.store.db,{fastTranslations:false}).snapshot('reader-a')};
 assert.deepEqual(withdrawn.allowance.costs,{translation:4,explanation:1,line:2,nearbyTwo:3,nearbyFive:4});
 assert.deepEqual(validateSchema(schema,withdrawn),[]);
 assert.ok(validateSchema(schema,{...pro,allowance:{...pro.allowance,costs:{...pro.allowance.costs,fastTranslation:0}}}).length);
});
