import {pinyin} from 'pinyin-pro';
import {normalizeRecordingText} from './recording-title.js';

// Catalogs sometimes print one title with a different Han character that
// reads the same. Spotify's 飄洋過海來看你 and QQ's 漂洋过海来看你 name one
// recording, as 想像/想象, 惟一/唯一 and 部份/部分 name one word. Script
// conversion cannot bridge them: 飄 simplifies to 飘, never to 漂.
//
// Two titles are alternate spellings when, after ordinary normalization, they
// have the same length and differ in at most one Han character in four (at
// least one), and each differing pair shares a toned reading. This compares
// titles only, never credits. It admits nothing by itself: a caller must
// already hold the same release, a tight clock and the performer.
const han=/^\p{Script=Han}$/u;
const readings=new Map();
function read(character) {
 let found=readings.get(character);
 if(!found){found=new Set(pinyin(character,{multiple:true,type:'array'}));readings.set(character,found);}
 return found;
}
export function alternateTitleSpelling(a,b) {
 if(typeof a!=='string'||typeof b!=='string')return false;
 const left=[...normalizeRecordingText(a)],right=[...normalizeRecordingText(b)];
 if(left.length<2||left.length!==right.length)return false;
 const allowed=Math.max(1,Math.floor(left.length/4));
 let differences=0;
 for(let i=0;i<left.length;i++) {
  if(left[i]===right[i])continue;
  if(++differences>allowed||!han.test(left[i])||!han.test(right[i]))return false;
  const theirs=read(right[i]);
  if(![...read(left[i])].some(reading=>theirs.has(reading)))return false;
 }
 return differences>0;
}
