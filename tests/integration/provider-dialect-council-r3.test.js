import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {sameProviderDialectPair} from '../../api/utils/provider-dialect.js';

// O3-R1: the pointer pair read back from jsonb (keys reordered by length) is
// the same pair, so a proof-reusing refresh with an unchanged estimate makes
// no locked pointer save.
test('a dialect pair read back from jsonb, keys reordered, is the same pair; a changed pair is not',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const pair={providerDialect:{version:'provider-dialect-1',source:{provider:'qq',id:'1829615'},language:'yue',label:'粤语',
   evidence_sha256:'40fea6f2b9b6b6b86ad3644f3cb72d8b053fac586d9fb9ae624b78ee3f0934c3',text_sha256:'761d2697816d67d570c3769c3d50c65ea264548ea4cf0f5678b35e4d9dbe81a8'},
  providerEvidence:{version:'provider-language-evidence-1',source:{provider:'qq',id:'1829615'},
   body:{track_role:'original_slot',field:'/data/lyric',format:'qrc',text_sha256:'644ec3ecb03a4369dbba4c215f1d9aeb861b76444855630ed1cf6694c553e813',scripts:['Hani'],script_method:'legacy-presence-v1'},
   observations:[{operation:'get_song_detail_yqq',field:'/data/info/lan/content/0',namespace:'qq.info.lan.category',scope:'song',subject:'source_language',
    raw:{id:146,value:'粤语'},observed_at:'2026-12-09T22:26:25.080Z',interpretation:'unknown',language:null}],
   decision:{status:'unspecific',candidate:null,reasons:['no_unique_specific_declaration']},semantic_sha256:'40fea6f2b9b6b6b86ad3644f3cb72d8b053fac586d9fb9ae624b78ee3f0934c3'}};
 const evidence={requestHash:'a'.repeat(64),...pair};
 const stored=(await db.query('SELECT $1::jsonb AS value',[JSON.stringify(evidence)])).rows[0].value;
 // jsonb really reorders the keys: a plain JSON.stringify comparison differs.
 assert.notEqual(JSON.stringify([stored.providerDialect,stored.providerEvidence]),JSON.stringify([pair.providerDialect,pair.providerEvidence]));
 assert.equal(sameProviderDialectPair(stored,evidence),true);
 assert.equal(sameProviderDialectPair(stored,{...evidence,providerDialect:{...pair.providerDialect,label:'国语',language:'cmn'}}),false);
 assert.equal(sameProviderDialectPair(stored,{requestHash:evidence.requestHash}),false);
 assert.equal(sameProviderDialectPair({},{requestHash:'b'}),true);
});
