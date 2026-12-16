import {normalizeRecordingText,stripTitleDescription} from './recording-title.js';

// An open marker list cannot prove that an unknown annotation is harmless.
// Keep every complete annotation/suffix as edition evidence except these
// closed release labels and reviewed, freshly source-bound sheet semantics.
const releaseLabel=/^(?:(?:super\s+|digital\s+)?deluxe(?:\s+edition)?|expanded\s+edition|standard\s+edition|single|ep|lp|album|bonus\s+tracks?|disc\s+\d{1,2}|cd\s*\d{1,2})$/iu;
const materialWords=/(?<![\p{L}\p{N}])(?:live|remaster(?:ed)?|re[\s-]?record(?:ed|ing)?|remix|mix(?:ed)?|version|edition|edit(?:ed)?|mono(?:phonic)?|stereo(?:phonic)?|instrumental|karaoke|acoustic|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|sped(?:\s+up)?|speed(?:\s+up)?|slowed(?:\s+down)?|nightcore|daycore|pitch(?:ed)?|dub|surround|spatial|dolby)(?![\p{L}\p{N}])|版本?|混音|现场|現場|演唱会|演唱會|重制|重製|重录|重錄|再录|再錄|伴奏|纯音乐|純音樂|不插电|不插電|清唱|翻唱|剪辑|剪輯|单声道|單聲道|立体声|立體聲|加速|减速|減速|ライブ|ライヴ|リミックス|バージョン|ヴァージョン|リマスター|モノラル|ステレオ|再録|라이브|리믹스|버전|리마스터|스테레오|모노|재녹음/iu;
export const descriptorSet=values=>[...new Set(values)].sort();
export const sameDescriptors=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function editionDetails(value,{album=false,information=[]}={}) {
 if(value===undefined||value==='')return {base:'',canonical:'',descriptors:[]};
 if(typeof value!=='string'||!value.trim()||value.length>1000||/\p{Surrogate}|[\u0000-\u001f]/u.test(value))return null;
 const text=value.normalize('NFKC').trim(),pairs={'(':')','[':']','{':'}','【':'】','「':'」','『':'』'},closers=new Set(Object.values(pairs));
 const pieces=[];let plain='',at=0;
 while(at<text.length) {
  const char=text[at];
  if(!pairs[char]){if(closers.has(char))return null;plain+=char;at++;continue;}
  if(plain){pieces.push({plain});plain='';}
  const start=at++,stack=[pairs[char]];
  while(at<text.length&&stack.length) {
   const next=text[at++];if(pairs[next]){stack.push(pairs[next]);if(stack.length>8)return null;}
   else if(closers.has(next)&&stack.pop()!==next)return null;
  }
  if(stack.length)return null;
  pieces.push({raw:text.slice(start,at),label:text.slice(start+1,at-1).trim()});if(pieces.length>64)return null;
 }
 if(plain)pieces.push({plain});
 const outside=pieces.filter(p=>p.plain!==undefined).map(p=>p.plain).join(' '),suffixes=outside.split(/\s+[-–—:|]\s+/u);
 let base=suffixes.shift().trim(),canonical='',descriptors=[];
 for(const piece of pieces) {
  if(piece.plain!==undefined){canonical+=piece.plain;continue;}
  const label=piece.label;if(!label)continue;
  const reviewed=information.some(rule=>normalizeRecordingText(outside)===rule.base&&normalizeRecordingText(label)===rule.label);
  const credits=/^(?:feat\.?|ft\.?|featuring|with)\s+\S/iu.test(label);
  const description=stripTitleDescription(`x (${label})`)==='x';
  if(reviewed||album&&releaseLabel.test(label)||credits||description&&!materialWords.test(label))continue;
  descriptors.push(normalizeRecordingText(label));canonical+=piece.raw;
 }
 for(const suffix of suffixes)if(suffix.trim()&&!(album&&releaseLabel.test(suffix.trim())))descriptors.push(normalizeRecordingText(suffix));
 // Bare album names remain release names. Explicitly qualified trailing
 // editions and live-venue phrases retain their entire supplied descriptor.
 if(album) {
  base=base.replace(/\s+(?:(?:super\s+|digital\s+)?deluxe(?:\s+edition)?|expanded\s+edition|standard\s+edition)$/iu,'');
  const remaster=/(?:^|\s)((?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+(?:version|edition))?)$/iu.test(base);
  const live=/\blive\s+(?:at|in|from|on|recordings?|performances?)\b.*$/iu.exec(base);
  const qualified=/\bacoustic\s+sessions?\b|\bre[\s-]?record(?:ed|ing)?\b|\b(?:sped|slowed|dolby|atmos|spatial|surround|reverb)\b|\bspeed\s+up\b|\bpitch(?:ed)?\s+(?:shift|up|down|[+-]?\d)/iu.test(base);
  const tail=/(?<![\p{L}\p{N}])(?:live|mix(?:ed)?|remix|version|edition|edit(?:ed)?|mono(?:phonic)?|stereo(?:phonic)?|instrumental|karaoke|acoustic|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|nightcore|daycore|reverb)(?:\s+\d{4})?$|\b\d+(?:\.\d+)?x$|\b\d{2,3}\s*bpm$/iu.test(base);
  const localized=materialWords.test(base.replace(/\p{Script=Latin}+/gu,''));
  // Without a delimiter the recording/release boundary is ambiguous. Retain
  // the complete qualified label rather than dropping earlier descriptors.
  if(remaster||live||qualified||tail||localized)descriptors.push(normalizeRecordingText(base));
 }else if(materialWords.test(base))descriptors.push(normalizeRecordingText(base));
 const titleText=canonical.replace(/\s*\((?:feat\.?|ft\.?|featuring|with)\s+[^()]+\)/giu,'');
 return {base:normalizeRecordingText(base),canonical:normalizeRecordingText(titleText),descriptors:descriptorSet(descriptors)};
}
