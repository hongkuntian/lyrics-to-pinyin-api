import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogVersionLanguage} from '../../api/utils/catalog-version-language.js';

test('catalog language versions require closed, terminal labels',()=>{
 for(const [title, expected] of [
  ['新美人主義（國）','zh'],['執迷不悔 - 国语版','zh'],['歌 [Mandarin Ver.]','zh'],
  ['給自己的情書 ("笑忘書" 廣東版)','yue'],['歌 (Cantonese Version)','yue'],['歌 [粵]','yue'],
  ['歌（國語版）（粵語版）','conflict'],['歌 (國語版 / 粵語版)','conflict'],['歌 (國粵語版)','conflict'],
  ['歌 Mandarin',undefined],['粵語老師',undefined],['(國)',undefined],['歌 (a Mandarin Version tribute)',undefined],
  ['歌 (國) 第三集',undefined],['歌 (國語精選)',undefined]
 ])assert.equal(catalogVersionLanguage([title]),expected,title);
 assert.equal(catalogVersionLanguage(['歌 (國)','歌 (Cantonese Version)']),'conflict');
 assert.equal(catalogVersionLanguage(['歌','歌 (Cantonese Version)']),'yue');
});
