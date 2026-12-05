export const CATALOG_VERSION_LANGUAGE_POLICY=2;

const cantonese=/(?:粵語版|粤语版|廣東版|广东版|廣東話版|广东话版|cantonese(?:\s+ver(?:sion|\.?)?)?)/iu;
const mandarin=/(?:國語版|国语版|普通話版|普通话版|mandarin(?:\s+ver(?:sion|\.?)?)?)/iu;
const bounded=(pattern,text)=>new RegExp('^(?:'+pattern.source+')$',pattern.flags).test(text);
const soundtrackVersion=/(?:主[題题][歌曲]|片[頭头尾]曲|插曲)\s*(\S+版)$/u;

export function catalogVersionLanguage(titles) {
 const languages=new Set();
 for(const title of titles) {
  let text=title.normalize('NFKC').trim();
  const suffixes=[];
  for(let match;(match=text.match(/(?:\(([^()]*)\)|\[([^\[\]]*)\])$/u));) {
   const suffix=(match[1]??match[2]).trim().replace(/^["“][^"”]{1,100}["”]\s*/u,'');
   suffixes.push(suffix);
   // A compound label must end the bracket, even when that bracket has separators.
   const attached=suffix.match(soundtrackVersion)?.[1];
   if(attached&&(bounded(cantonese,attached)||bounded(mandarin,attached)))suffixes.push(attached);
   text=text.slice(0,match.index).trimEnd();
  }
  if(!text)continue;
  const stem=text.match(/(?:[\s–—-])((?:Mandarin|Cantonese) (?:version|ver\.?)|(?:國語|国语|普通話|普通话|粵語|粤语|廣東|广东|廣東話|广东话)版)$/iu);
  if(stem)suffixes.push(stem[1]);
  for(const suffix of suffixes.flatMap(value=>value.split(/\s*[/、&]\s*/u))) {
   if(/^(?:國粵語|国粤语|粵國語|粤国语)(?:版)?$/u.test(suffix))return 'conflict';
   if(/^[粵粤]$/u.test(suffix)||bounded(cantonese,suffix))languages.add('yue');
   if(/^[國国]$/u.test(suffix)||bounded(mandarin,suffix))languages.add('zh');
  }
 }
 return languages.size>1?'conflict':[...languages][0];
}
