import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogVersionLanguage} from '../../api/utils/catalog-version-language.js';

test('catalog language versions require closed, terminal labels',()=>{
 for(const [title, expected] of [
  ['新美人主義（國）','zh'],['執迷不悔 - 国语版','zh'],['歌 [Mandarin Ver.]','zh'],
  ['給自己的情書 ("笑忘書" 廣東版)','yue'],['歌 (Cantonese Version)','yue'],['歌 [粵]','yue'],
  ['水連天 (第十五屆全國運動會開幕式主題歌粵語版)','yue'],
  ['歌（电视剧《节目》片尾曲国语版）','zh'],
  ['歌（國語版）（粵語版）','conflict'],['歌 (國語版 / 粵語版)','conflict'],['歌 (國粵語版)','conflict'],
  ['歌 Mandarin',undefined],['粵語老師',undefined],['(國)',undefined],['歌 (a Mandarin Version tribute)',undefined],
  ['歌 (國) 第三集',undefined],['歌 (國語精選)',undefined],
  ['歌 (向粵語版致敬)',undefined],['歌 (首播粵語版)',undefined],
  ['歌 (電視劇主題歌粵語版花絮)',undefined],['歌 (電影主題曲國)',undefined],
  ['歌 (電影主題歌粵語版 / 精選)',undefined],['歌 (主題歌國粵語版)',undefined],
  ['歌 (主題歌粵語版本)',undefined],['歌 (粵語版主題歌)',undefined],
 ])assert.equal(catalogVersionLanguage([title]),expected,title);
 assert.equal(catalogVersionLanguage(['歌 (國)','歌 (Cantonese Version)']),'conflict');
 assert.equal(catalogVersionLanguage(['歌','歌 (Cantonese Version)']),'yue');
});
