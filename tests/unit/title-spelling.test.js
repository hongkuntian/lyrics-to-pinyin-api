import test from 'node:test';
import assert from 'node:assert/strict';
import {alternateTitleSpelling} from '../../api/utils/title-spelling.js';

test('a same-reading Han character spells one title two ways',()=>{
 // Spotify 7qvKev82EYzkOsqJgvM4ea and QQ 108785412: 飄 simplifies to 飘, never to 漂.
 for(const [a,b] of [['飄洋過海來看你','漂洋过海来看你'],['想像之中','想象之中'],['惟一','唯一'],['我的一部份','我的一部分'],
   ['飄洋過海來看你 (Live)','漂洋过海来看你 (Live)']])
  assert.equal(alternateTitleSpelling(a,b),true,`${a} / ${b}`);
});
test('scripts, readings, lengths and non-Han text are never alternate spellings',()=>{
 for(const [a,b] of [
  ['後來','后来'],                // equal after normalization: the ordinary comparison owns it
  ['漂洋过湖来看你','漂洋过海来看你'], // 湖 hú and 海 hǎi read differently
  ['漂羊过海','飘洋过海'],          // two changes in four characters
  ['他','她'],                      // one character
  ['漂洋过海来看你','漂洋过海来看'],   // different lengths
  ['Love Song','Lave Song'],['星空A','星空B'],['星空','星空'],
  ['想象','想像 (Live)'],[null,'星空'],['星空',undefined]])
  assert.equal(alternateTitleSpelling(a,b),false,`${a} / ${b}`);
});
