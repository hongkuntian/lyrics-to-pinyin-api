import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {analyzeLyricLanguage} from '../../api/utils/lyric-language.js';
import {qqLanguageObservations} from '../../api/utils/provider-language-evidence.js';
import {resolveProviderDialect} from '../../api/utils/provider-dialect.js';
// The same validator provider-language-evidence's contract test uses.
const require=createRequire(import.meta.url),nodeRequire=createRequire(require.resolve('@vercel/node/package.json')),
 configRequire=createRequire(nodeRequire.resolve('@vercel/static-config/package.json'));
const Ajv2020=configRequire('ajv/dist/2020.js').default;
const schema=JSON.parse(readFileSync(new URL('../../contracts/provider-dialect.schema.json',import.meta.url)));
const outer=JSON.parse(readFileSync(new URL('../../contracts/music-romanize-success.schema.json',import.meta.url)));
const validate=new Ajv2020({strict:true}).compile(schema);
const lines=['合成第一行','合成第二行'];
function estimate() {
 const evidence={...qqLanguageObservations('1829615',{track_info:{id:1829615,language:1},info:{lan:{title:'歌曲语种',content:[{id:146,value:'粤语'}]}}}),
  body:{track_role:'original_slot',field:'/data/lyric',format:'qrc'}};
 const response={song:{id:'1829615'},lines:lines.map(original=>({original})),quality:{instrumental:false},song_details:{source:'qq',source_id:'1829615'},
  metadata:{language_details:analyzeLyricLanguage(lines,{providerEvidence:evidence,providerSource:{provider:'qq',id:'1829615'}})}};
 return resolveProviderDialect(response,{song:{source:'qq',id:'1829615',title:'红日 (粤语)',album:'红日'},target:{title:'紅日',album:'紅日'}});
}
test('provider-dialect-1 is an exact additive optional property of v1 language details',()=>{
 const {$schema,title,...embedded}=schema;
 const details=outer.properties.metadata.properties.language_details;
 assert.deepEqual(details.properties.provider_dialect,embedded);
 assert.equal(details.required.includes('provider_dialect'),false);
 assert.equal(validate(estimate()),true,JSON.stringify(validate.errors));
});
test('the closed estimate schema rejects unknown fields, codes, labels and hashes',()=>{
 for(const mutate of [v=>v.extra=true,v=>v.version='provider-dialect-2',v=>v.source.extra=true,v=>v.source.provider='lrclib',
  v=>v.source.id='0',v=>v.language='zh',v=>v.language='yue-HK',v=>v.label='纯音乐',v=>v.evidence_sha256='a',v=>v.text_sha256='X'.repeat(64),
  v=>delete v.text_sha256]) {
  const value=estimate();mutate(value);assert.equal(validate(value),false,JSON.stringify(value));
 }
});
