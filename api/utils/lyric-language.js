import {francAll} from 'franc-min';
import {resolveProviderLanguageEvidence} from './provider-language-evidence.js';

const toTag={eng:'en',spa:'es',fra:'fr',por:'pt',deu:'de',ita:'it',rus:'ru',ukr:'uk',bul:'bg',srp:'sr',hrv:'hr',pol:'pl',ces:'cs',slk:'sk',nld:'nl',swe:'sv',dan:'da',fin:'fi',nor:'no',nob:'nb',ron:'ro',hun:'hu',tur:'tr',ell:'el',ara:'ar',pes:'fa',urd:'ur',hin:'hi',ben:'bn',tam:'ta',tel:'te',mar:'mr',tha:'th',vie:'vi',ind:'id',zlm:'ms',tgl:'tl',heb:'he',jpn:'ja',kor:'ko',cmn:'zh',yue:'yue',cat:'ca',lit:'lt',lav:'lv',est:'et',sqi:'sq',kaz:'kk',uzn:'uz',aze:'az',bel:'be',mal:'ml',kan:'kn',guj:'gu',pan:'pa',nep:'ne',sin:'si',khm:'km',mya:'my',amh:'am',swh:'sw'};
export const scriptsOf=text=>[
 ['Jpan',/[\p{Script=Hiragana}\p{Script=Katakana}]/u],['Kore',/\p{Script=Hangul}/u],['Hani',/\p{Script=Han}/u],
 ['Latn',/\p{Script=Latin}/u],['Cyrl',/\p{Script=Cyrillic}/u],['Arab',/\p{Script=Arabic}/u],['Deva',/\p{Script=Devanagari}/u],
 ['Thai',/\p{Script=Thai}/u],['Hebr',/\p{Script=Hebrew}/u],['Grek',/\p{Script=Greek}/u],['Taml',/\p{Script=Tamil}/u]
].filter(([,pattern])=>pattern.test(text)).map(([script])=>script).filter(s=>s!=='Hani'||!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text));
// Hindi as providers deliver it, in Latin letters; franc calls it Hausa. A
// conservative lexical check mirrors the app's: frequent words that are rare as
// standalone words in other Latin-script languages, plus broad coverage. Urdu
// written the same way is indistinguishable by text alone.
const hindiCore=new Set(('hai hain nahi nahin mujhe tujhe mera meri mere tera teri tere kya kyun kyon yeh woh aur bhi dil pyaar pyar ishq tum tumhe tumhein tumse tumne tumhari tumhara hum humein kuch kabhi abhi phir saath zindagi jaana mein hoon tha thi raha rahi rahe gaya gayi kaise kahan yahan wahan jab karo chalo dekho aaja jaane haan koi kahin apna apni apne raat sapne khwab aankhein aankhon baat baatein dard jaan mohabbat duniya lagta lagti hota hoti hoga khuli khidki subah kehta kehti rukne ruk sun suno chahiye chahta chahti mohe piya sajna kaha kisi shayad').split(' '));
const hindiFunction=new Set('main ho na ke ki ka ko se to jo hi ye wo tak par bin ab'.split(' '));
const latinOnly=text=>!/[^\p{Script=Latin}\p{M}\p{P}\p{S}\p{Z}\p{N}\s]/u.test(text);
const latinWords=text=>text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
export function romanizedHindi(text,{line=false}={}) {
 if(!latinOnly(text))return false;
 const words=latinWords(text);if(!words.length)return line;
 const core=words.filter(w=>hindiCore.has(w)),covered=words.filter(w=>hindiCore.has(w)||hindiFunction.has(w)).length;
 return line?core.length>=1&&covered/words.length>=0.25:words.length>=6&&new Set(core).size>=3&&covered/words.length>=0.3;
}
// Arabic as singers and fans write it in Latin letters (Arabizi), digits standing for
// letters Latin lacks: 3 ع, 7 ح, 2 ء, 5 خ, 9 ق. franc and Apple's recognizer call it
// Indonesian or worse. A conservative check mirrors the app's (RomanizedArabic): words
// common in Egyptian, Levantine, Gulf and Maghrebi lyrics and rare as standalone words in
// other Latin-script languages, plus words with one of those digits beside a letter.
// Loanwords other languages' lyrics use (habibi aside: wallah, yalla, inshallah) and
// short words shared with Spanish, French or English (ya, el, la, ana, bas, mesh) only
// count toward coverage. No Arabic script is inferred.
const arabicCore=new Set(('habibi habibti habiby habibty albi alby albe omri omry enta inta ezay ezzay izzay keda kida awi awy '+
 'delwaati leih leeh ayez ayza aref arfa bahebak bahebek bahibak bahibik bhebak bhebek bhebbak bhebbik eineik einek eyneyk '+
 'enaya oyoun eyoun aywa aiwa bokra bukra emta imta ashan alashan hayati hayaty rohi helw helwa gamil gamila gameel wayak '+
 'wayaki ahwa khalas nour kteer ktir baddi biddi badde heik shway shwaya shwaye shwayye mafi wlek walak yalli lesh '+
 'leysh mnih tfadal wayed wayid shlonak shlonich shlon galbi gelbi qalbi abeek yaani bghit nbghik kanbghik bghitek bezzaf '+
 'bzaf bzzaf dyali dyal dyalek kifach kifash kifesh mzyan mezyan mzyana khoya khouya hbiba hbibi nta nti zwin zwina '+
 'hobbi hubbi ghali layali layaly wahshtini leil ehna dayman mafeesh mafish tayeb').split(' '));
const arabicFunction=new Set('ya el il al wa w we fi min men ana ma la bas mesh mish msh law lama ala enti howa hiya heya ah habib wallah wallahi yalla yallah inshallah mashallah shu sho'.split(' '));
// Times, ordinals and counts in other languages (3am, 2e, 5h, 3x), and a few names and slang spellings.
const notArabizi=/^\d+(?:am|pm|h|min|s|st|nd|rd|th|e|er|re|ere|ère|eme|ème|ieme|ième|nde|o|a|k|x|d|g|m)$/u;
const notArabiziWords=new Set('mp3 h2o 2pac 2night 2nite 2day 2gether 2moro 2morrow b2b p2p'.split(' '));
const arabiziDigits=/(?:\p{L}[23579]|[23579]\p{L})/u;
const arabiziWords=text=>text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>/\p{L}/u.test(w));
const arabiziCore=word=>arabicCore.has(word)||(arabiziDigits.test(word)&&!notArabizi.test(word)&&!notArabiziWords.has(word));
export function romanizedArabic(text,{line=false}={}) {
 if(!latinOnly(text))return false;
 const words=arabiziWords(text);if(!words.length)return line;
 const core=words.filter(arabiziCore),covered=words.filter(w=>arabiziCore(w)||arabicFunction.has(w)).length;
 return line?core.length>=1&&covered/words.length>=0.25:words.length>=6&&new Set(core).size>=3&&covered/words.length>=0.3;
}
// Indonesian and Malay share most of their vocabulary, and franc's choice between
// them follows the topic of the text, not the standard: authored Indonesian and
// Malay versions of the same lines score the same way. So the detector only
// says "one of the two"; words common in one standard and rare in the other
// decide, including the standard spelling pairs (karena/kerana, bahwa/bahawa,
// pikir/fikir). Words both use in lyrics (tak, takkan, tiada, bila,
// boleh, saja, esok, kau) are deliberately left out. The app keeps the same
// lists and follows this label when it has one.
const indonesianMarkers=new Set('nggak enggak ngga gak bisa aja karena banget sih dong kok lho deh udah gimana bilang kayak gue lo emang jendela besok kapan uang sore cewek cowok mau butuh bikin kangen pacar kalian bahwa coba pikir pikiran senantiasa kabar istri arti'.split(' '));
const malayMarkers=new Set('awak kerana sahaja faham nak mahu kat tingkap dah ni tu sikit jom pasal duit budak petang korang bahawa cuba fikir fikiran sentiasa khabar isteri erti wang selepas seronok tengok cakap'.split(' '));
const malayicMarkers=text=>{const words=latinWords(text);return {id:words.filter(w=>indonesianMarkers.has(w)).length,ms:words.filter(w=>malayMarkers.has(w)).length};};
export function indonesianOrMalay(text) {
 const {id,ms}=malayicMarkers(text);
 return ms>=2&&ms>id?'ms':id>=2&&id>ms?'id':null;
}
// Apple's catalog files some songs under these national genres.
const malayicCategory=category=>/\bmalaysian pop\b/.test(category)?'ms':/\bindo pop\b/.test(category)?'id':null;
export function hasHanLyricText(response) {
 const text=response?.lines?.map(line=>line.original??'').join('\n')??'';
 const scripts=scriptsOf(text);
 return scripts.includes('Hani')&&!scripts.includes('Jpan')&&!scripts.includes('Kore');
}
function classify(text,malayicHint=null) {
 const scripts=scriptsOf(text);
 if(scripts.includes('Jpan'))return {language:'ja',confidence:'script',scripts};
 if(scripts.includes('Kore'))return {language:'ko',confidence:'script',scripts};
 if(scripts.includes('Hani'))return {language:'zh',confidence:'script_only',scripts};
 if(romanizedHindi(text))return {language:'hi-Latn',confidence:'estimated',scripts};
 if(romanizedArabic(text))return {language:'ar-Latn',confidence:'estimated',scripts};
 const ranked=francAll(text,{minLength:80});
 const [best,score]=ranked[0]??['und',0],second=ranked[1]?.[1]??0;
 // Long lyrics can have close normalized scores between related languages.
 // These remain estimates; short/near-tied passages stay explicitly unknown.
 const margin=[...text].filter(c=>/\p{L}/u.test(c)).length>=300?0.003:0.02;
 // franc also scores casual Indonesian as Madurese, Sundanese or Javanese by a
 // few hundredths; those count as the same cluster when Indonesian and Malay
 // are both close to the top.
 const near=code=>(ranked.find(([c])=>c===code)?.[1]??0)>=score-0.05,pair=['ind','zlm'].includes(best);
 if(pair||(['mad','sun','jav'].includes(best)&&near('ind')&&near('zlm'))) {
  // In order: two or more marker words, the catalog's national genre, one Malay
  // word with none Indonesian where the detector also leans Malay.
  const {id,ms}=malayicMarkers(text);
  const decided=indonesianOrMalay(text)??malayicHint??(best==='zlm'&&ms===1&&id===0?'ms':null);
  if(decided)return {language:decided,confidence:'estimated',scripts};
  // Without evidence for Malay the pair is Indonesian, once it leads every other language.
  const lead=['ind','zlm'].includes(ranked[1]?.[0])?score-(ranked[2]?.[1]??0):score-second;
  if(pair)return lead>=margin?{language:'id',confidence:'estimated',scripts}:{language:'und',confidence:'unknown',scripts};
 }
 if(best==='und'||score-second<margin)return {language:'und',confidence:'unknown',scripts};
 return {language:toTag[best]??best,confidence:'estimated',scripts};
}
export function analyzeLyricLanguage(lines,{genres=[],verified=false,versionLanguage,providerEvidence,providerSource}={}) {
 const malayicHint=verified?malayicCategory(genres.join(' ').toLowerCase()):null;
 const text=lines.join('\n'),overall=classify(text,malayicHint),scripts=[...new Set(lines.flatMap(scriptsOf))];
 // Within a romanized-Hindi or romanized-Arabic song, a short line in that language keeps the song's label.
 // Within an Indonesian or Malay song, a line classified as either keeps the song's label.
 const rows=lines.map(line=>{
  if(overall.language==='hi-Latn'&&romanizedHindi(line,{line:true}))return {language:'hi-Latn',confidence:'estimated',scripts:scriptsOf(line)};
  if(overall.language==='ar-Latn'&&romanizedArabic(line,{line:true}))return {language:'ar-Latn',confidence:'estimated',scripts:scriptsOf(line)};
  const row=classify(line,malayicHint);
  return ['id','ms'].includes(overall.language)&&['id','ms'].includes(row.language)?{...row,language:overall.language}:row;
 });
 const languages=[...new Set(rows.filter(r=>r.language!=='und').map(r=>r.language))];
 const significant=new Set(scripts.filter(s=>s!=='Hani'));
 const latinPassages=lines.filter(line=>(line.match(/\p{Script=Latin}/gu)??[]).length>=12 && !/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line));
 const hanLatin=overall.language==='zh'&&latinPassages.length>=2;
 const mixed=hanLatin || significant.size>1 || (languages.length>1 && rows.filter(r=>r.language!==overall.language && r.language!=='und').length>=2);
 let pronunciation=['ja','ko','ru'].includes(overall.language)?overall.language:null,basis=overall.confidence;
 if(overall.language==='zh') {
  const markers=new Set('嘅咗咁啲嘢佢哋唔冇嚟喺'),used=new Set(),markedRows=new Set();let marked=0;
  for(const line of lines){const found=[...line].filter(c=>markers.has(c));if(found.length){marked++;markedRows.add(line.replace(/\s+/gu,''));}found.forEach(c=>used.add(c));}
  const recurring=marked>=2&&used.size>=3;
  const category=verified?genres.join(' ').toLowerCase():'';
  const mandarin=/mandopop|mandarin pop|国语流行|國語流行|华语流行|華語流行/.test(category);
  const cantonese=/cantopop|cantonese pop|粤语流行|粵語流行|廣東流行|广东流行/.test(category);
  const explicit=verified&&['zh','yue','conflict'].includes(versionLanguage)?versionLanguage:null;
  if(explicit&&!significant.has('Jpan')&&!significant.has('Kore')) {
   if(explicit!=='conflict'&&!(explicit==='zh'&&recurring&&markedRows.size>=2)){pronunciation=explicit;basis='catalog_recording_version';}
  } else if(!significant.has('Jpan')&&!significant.has('Kore') && !(mandarin&&(cantonese||recurring))) {
   if(cantonese||recurring){pronunciation='yue';basis=cantonese?'catalog_category':'cantonese_wording';}
   else if(mandarin){pronunciation='zh';basis='catalog_category';}
  }
 }
 const result={version:1,primary:pronunciation==='yue'?'yue':overall.language,languages:mixed?languages:[pronunciation==='yue'?'yue':overall.language],
  scripts,mixed,confidence:overall.confidence,pronunciation_language:pronunciation,pronunciation_basis:basis,
  lines:rows.map((row,index)=>({sourceID:`L${String(index+1).padStart(4,'0')}`,language:row.language,confidence:row.confidence}))};
 if(providerEvidence!==undefined)result.provider_evidence=resolveProviderLanguageEvidence(lines,result,providerEvidence,providerSource);
 return result;
}
