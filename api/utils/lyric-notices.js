import {createRequire} from 'node:module';
import chinese from 'chinese-conv';
const require=createRequire(import.meta.url);
const policy=require('../data/lyric-notice-policy.json');
if(policy.version!==1)throw new Error('unsupported_lyric_notice_policy');
const rules=policy.rules.map(rule=>({...rule,regex:new RegExp(rule.pattern,'u')}));
// Each wrapper is an opening and a closing character: `[]`, `【】`, `「」`, `『』`.
const wrappers=policy.wrappers.map(pair=>[...pair]);
if(!wrappers.length||wrappers.some(pair=>pair.length!==2))throw new Error('unsupported_lyric_notice_policy');
const wrapperCharacters=new Set(wrappers.flat());

// Comparison only: never change the retained source words. One wrapper pair
// is optional syntax around a complete row, not a general deletion rule.
// Wrappers are read before script conversion, which spells `『』` as `‘’`.
export function classifyLyricNotice(text) {
  if(typeof text!=='string'||text.length>4000||/[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return null;
  let characters=[...text.normalize('NFKC').replace(/\s+/gu,'')];
  if(wrappers.some(([open,close])=>characters.length>1&&characters[0]===open&&characters.at(-1)===close))characters=characters.slice(1,-1);
  if(characters.some(character=>wrapperCharacters.has(character)))return null;
  const key=chinese.sify(characters.join('')).toLowerCase();
  return rules.find(rule=>rule.regex.test(key))?.kind??null;
}
