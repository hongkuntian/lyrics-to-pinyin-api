// Recorded provider responses go into this public repository, so performed
// lyric text never does. Each lyric sheet keeps its format, timing, rows, word
// boundaries, scripts and repetition; the words themselves are permuted with a
// key that exists only while recording and is then discarded:
//   - Han characters swap within the recording's own characters of the same
//     simplified/traditional class; a traditional character swaps as its
//     simplified form and keeps its own script, so 為 in one sheet and 为 in
//     another stay one character to the backend's comparisons; kana and
//     Hangul swap within their kind;
//   - other words (Latin, Cyrillic, Greek) swap with same-length words of the
//     recording's vocabulary in the same alphabet;
//   - metadata names that also appear in lyric rows (title, artists, album),
//     credit and rights-notice rows, performer labels, Cantonese marker
//     characters, digits and punctuation stay as they are.
// The same text maps the same way in every provider's sheet, so cross-provider
// comparisons still hold. A recording whose replay disagrees with its live
// result is marked unfaithful by the caller (reported-songs.mjs).
import {randomBytes,createHmac} from 'node:crypto';
import chinese from 'chinese-conv';
import {decryptQRC,encryptQRC} from '../../api/utils/vendor/qq-qrc-codec.js';
import {decodeKRC} from '../../api/utils/kugou-krc.js';
import {classifyLyricNotice} from '../../api/utils/lyric-notices.js';
import {creditLabelKey,isProductionRole} from '../../api/utils/lyric-credit-policy.js';
import {deflateSync} from 'node:zlib';
import {decodeBody} from './provider-traffic.mjs';
import {simplifyRecordingScript} from '../../api/utils/recording-script.js';

// 2: fields the backend never reads are dropped and unreviewed text refuses a recording.
// Version 3 still covers the 2026-12-17 change that permutes a traditional and a
// simplified character as one key: no field is dropped or refused, and replay never
// redacts again. Cassettes recorded before it keep separate traditional and
// simplified keys, so an older mixed-script recording can still replay unfaithfully.
export const REDACTION_VERSION=3;
const KRC_CODEC=Buffer.from([64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105]);
const CANTONESE_MARKERS=new Set('嘅咗咁啲嘢佢哋唔冇嚟喺');
// Hosts whose responses carry no performed text, and hosts whose lyric fields are known.
const METADATA_HOSTS=/(^|\.)(itunes\.apple\.com|api\.music\.apple\.com|musicbrainz\.org|wikidata\.org|open\.spotify\.com|api\.spotify\.com)$/;
const LYRIC_HOSTS={netease:/netease|music\.163\.com/,qq:/(^|\.)y\.qq\.com$/,kugou:/(^|\.)kugou\.com$/,lrclib:/(^|\.)lrclib\.net$/};
const NETEASE_SHEETS=new Set(['lrc','tlyric','romalrc','klyric','yrc','ytlrc','yromalrc']);
// Fields of lyric hosts that name things (song, alias, album, artist, translated
// title, lyric uploader), by exact path: array items as [], numbered keys as N.
// Their text is public and may be sung, so it stays verbatim everywhere.
const METADATA_PATHS={
 kugou:/^\$\.candidates\[\]\.(?:singer|nickname)$/,
 lrclib:/^\$(?:\[\])?\.(?:name|trackName|artistName|albumName)$/,
 qq:new RegExp('^\\$\\.(?:'+[
  'data\\.(?:album|mv|singer|song)\\.(?:name|itemlist\\[\\]\\.(?:name|singer))',
  'data\\.song\\.list\\[\\]\\.(?:songname|songname_hilight|albumname|albumname_hilight|singer\\[\\]\\.(?:name|name_hilight))',
  'album_N\\.data\\.songList\\[\\]\\.songInfo\\.(?:name|title|subtitle|album\\.(?:name|title|subtitle)|singer\\[\\]\\.(?:name|title))',
  'details(?:_N)?\\.data\\.(?:extras\\.(?:name|subtitle|transname)|info\\.(?:company|genre|lan|pub_time)\\.title|track_info\\.(?:name|title|subtitle|album\\.(?:name|title|subtitle)|singer\\[\\]\\.(?:name|title)))',
  '(?:lyric|lyric_N|req)\\.data\\.introduceText\\[\\]\\.title',
 ].join('|')+')$'),
 netease:new RegExp('^\\$\\.(?:'+[
  'result\\.songs\\[\\]\\.(?:name|alias\\[\\]|transNames\\[\\]|artists\\[\\]\\.name|album\\.(?:name|alia\\[\\]|transNames\\[\\]))',
  'songs\\[\\]\\.(?:name|mainTitle|additionalTitle|alia\\[\\]|al\\.name|ar\\[\\]\\.name)',
  'data\\.artist\\.(?:name|alias\\[\\]|transNames\\[\\])',
  '(?:lyricUser|transUser)\\.nickname',
  'data\\.user\\.(?:nickname|userName|shortUserName)',
  'data\\.secondaryExpertIdentiy\\[\\]\\.expertIdentiyName',
 ].join('|')+')$'),
};
// Lyric copies and prose the backend never reads are dropped instead of
// rewritten: LRCLIB's YAML `lyricsfile` repeats the sheet with word timing;
// QQ search items preview lines (`lyric`, `lyric_hilight`) and QQ's song detail
// `info.intro` is editorial prose that quotes them; NetEase artist profiles
// carry biographies and signatures (the backend reads only the names).
const NETEASE_PROSE=new Set(['briefDesc','signature','description','detailDescription']);
const dropped=(host,key,parentKey)=>LYRIC_HOSTS.lrclib.test(host)&&key==='lyricsfile'
 ||LYRIC_HOSTS.qq.test(host)&&(key==='intro'&&parentKey==='info'||(key==='lyric'||key==='lyric_hilight')&&parentKey==='list')
 ||LYRIC_HOSTS.netease.test(host)&&NETEASE_PROSE.has(key);
// Text a lyric host returns outside its sheets and name fields must be one of
// these reviewed labels (paths with array items as [], numbered keys as N).
// Anything else refuses the recording: a field the rules do not know can carry
// lyrics of songs whose sheets were never fetched, which no comparison with the
// fetched sheets can see (QQ's search previews were such a field).
const REVIEWED_TEXT={
 kugou:/^\$\.(?:keyword|candidates\[\]\.(?:song|product_from|nickname|parinfo\[\]\[\]))$/,
 lrclib:/^\$\.message$/,
 qq:/^\$\.(?:message|data\.(?:keyword|qc\[\]\.text|song\.list\[\]\.format)|details(?:_N)?\.data\.info\.(?:company|genre|lan)\.content\[\]\.value)$/,
 netease:/^\$\.data\.(?:identify\.imageDesc|simpleUserIdentify\.imageDesc|artist\.identifyTag\[\]|user\.experts\.N)$/,
};

// Alphabets written in spaced words swap whole words, like Latin: letter
// swaps would scramble the trigram statistics language detection reads.
const WORD_SCRIPTS=['Cyrillic','Greek'].map(name=>[name,new RegExp(`\\p{Script=${name}}`,'u')]);
const kind=char=>{
 if(/\p{Script=Han}/u.test(char))return char.length===1&&!CANTONESE_MARKERS.has(char)?'han':null;
 for(const [name,pattern] of WORD_SCRIPTS)if(pattern.test(char))return `alpha:${name}`;
 if(/\p{Script=Hiragana}/u.test(char))return 'hira';
 if(/\p{Script=Katakana}/u.test(char))return char==='ー'||char==='・'?null:'kata';
 if(/\p{Script=Hangul}/u.test(char))return /[가-힣]/.test(char)?'hangul':null;
 if(/[\p{Script=Latin}]/u.test(char)||/\p{M}/u.test(char))return 'letter';
 if(/\p{L}/u.test(char))return char.length===1?`char:${scriptName(char)}`:null;
 return null;
};
const SCRIPTS=['Cyrillic','Greek','Thai','Arabic','Hebrew','Devanagari','Tamil','Bengali','Telugu','Lao','Khmer','Myanmar','Georgian','Armenian'];
const scriptName=char=>SCRIPTS.find(name=>new RegExp(`\\p{Script=${name}}`,'u').test(char))??'other';
function hanClass(char) {
 if(chinese.sify(char)!==char)return 'trad';
 if(chinese.tify(char)!==char)return 'simp';
 return 'both';
}
// The backend compares sheets after simplifying them (normalizeRecordingText):
// a traditional sheet and a simplified sheet of one recording agree there.
// Permute the simplified form, then give a traditional character back a
// traditional form of its swap, so both properties survive redaction.
const simplifiedHan=char=>{const s=simplifyRecordingScript(char);return s.length===char.length&&/^\p{Script=Han}$/u.test(s)?s:char;};
function traditionalHan(simplified) {
 const t=chinese.tify(simplified);
 return t!==simplified&&t.length===simplified.length&&simplifiedHan(t)===simplified?t:simplified;
}

// --- sheet formats: split each row into markup (kept) and performed text ---
// Only recognised markup is kept: LRC timestamps, line timing [start,duration]
// and word timing (start,duration[,x]) or <start,duration[,x]>. Any other
// bracketed text is performed text.
const TIMING_TOKEN=/(\[\d{1,4}:\d{1,2}(?:[.:]\d{1,4})?\]|\[\d+,\d+\]|\(\d+,\d+(?:,-?\d+)?\)|<\d+,\d+(?:,-?\d+)?>)/;
// Tag rows keep their name. Number and ID tags stay whole while they hold no
// text, as does the emptied KRC language row (rewriteKRC). Any other tag value
// is text, the song-name headers included: QQ checks [ti:] and [ar:] against
// the song's own names, and those names survive because the song's metadata
// phrases are kept wherever they appear (rowMask); the rest of a header is
// permuted like any row.
const TAG_ROW=/^(\s*\[)(ti|ar|al|au|by|offset|length|re|ve|id|kana|hash|sign|qq|total|tool|language|#)(:)([^\]]*)(\]\s*)$/i;
const ID_TAGS=/^(?:offset|length|id|hash|total)$/i;
// NetEase JSON rows ({"t":…,"c":[{"tx":"作曲: "},…]}) keep their structure and
// their tx strings are text like any row's, so credits stay and lines do not.
// Only a row that is exactly the serialization of that shape (an integer t,
// no repeated key, no escape, nothing outside the parsed fields) is kept
// structured (credit rows have t -1); a row of any other form is all text.
const JSON_ROW_TEXT=/("tx":")([^"\\]*)(")/g;
function jsonRowParts(row) {
 if(!/^\{.*\}$/.test(row)||row.includes('\\'))return null;
 let json;try{json=JSON.parse(row);}catch{return null;}
 if(!json||typeof json!=='object'||Object.keys(json).some(key=>!['t','c'].includes(key))||!Array.isArray(json.c))return null;
 if(!Number.isSafeInteger(json.t)||JSON.stringify(json)!==row)return null;
 if(!json.c.every(part=>part&&typeof part==='object'&&typeof part.tx==='string'&&Object.keys(part).every(key=>['tx','li','or'].includes(key))
  &&['li','or'].every(key=>part[key]===undefined||typeof part[key]==='string'&&!decodedForms(part[key]).some(isText))))return null;
 const matches=[...row.matchAll(JSON_ROW_TEXT)];
 if(matches.length!==json.c.length||matches.some((match,i)=>match[2]!==json.c[i].tx))return null;
 const parts=[];let at=0;
 for(const match of matches){const start=match.index+match[1].length;parts.push({markup:row.slice(at,start)},{text:match[2]});at=start+match[2].length;}
 parts.push({markup:row.slice(at)});
 return parts.filter(part=>part.markup!==''&&part.text!=='');
}
function splitRow(row) {
 const tag=TAG_ROW.exec(row);
 if(tag) {
  const [,open,name,colon,value,close]=tag;
  if(/^language$/i.test(name)&&value===''||ID_TAGS.test(name)&&!decodedForms(value).some(isText))return [{markup:row}];
  return [{markup:open+name+colon},{text:value},{markup:close}].filter(part=>part.markup!==''&&part.text!=='');
 }
 const json=jsonRowParts(row);if(json)return json;
 return row.split(TIMING_TOKEN).filter(part=>part!=='').map(part=>new RegExp(`^${TIMING_TOKEN.source}$`).test(part)?{markup:part}:{text:part});
}

class Permuter {
 constructor(key){this.key=key;this.vocabulary=new Map();this.maps=new Map();}
 // Pass 1: learn the recording's own characters and words.
 learn(text,mask) {
  for(const token of tokens(text,mask)) {
   if(token.protected)continue;
   const bucket=bucketOf(token);if(!bucket)continue;
   if(!this.vocabulary.has(bucket))this.vocabulary.set(bucket,new Set());
   this.vocabulary.get(bucket).add(token.kind==='han'?simplifiedHan(token.key):token.key);
  }
 }
 seal() {
  for(const [bucket,set] of this.vocabulary) {
   const items=[...set].sort(),shuffled=[...items];
   for(let i=shuffled.length-1;i>0;i--){const j=this.random(`${bucket}:${i}`)%(i+1);[shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];}
   const map=new Map(items.map((item,i)=>[item,shuffled[i]]));
   // A word alone in its bucket becomes a keyed pseudo-word of the same letters' kind.
   if(items.length===1&&bucket.startsWith('word:'))map.set(items[0],this.pseudoWord(items[0],bucket));
   this.maps.set(bucket,map);
  }
 }
 random(label){return createHmac('sha256',this.key).update(label).digest().readUInt32BE(0);}
 pseudoWord(word,bucket) {
  const script=/^word:(alpha:[A-Za-z]+):/.exec(bucket)?.[1];
  if(script) {
   // Letters of the recording's own words in that alphabet, or the word's own.
   const own=[...this.vocabulary].filter(([b])=>b.startsWith(`word:${script}:`)).flatMap(([,set])=>[...set]).join('');
   const pool=[...new Set(own.length>=6?own:word)];
   return [...word].map((c,i)=>kind(c)===script?pool[this.random(`${word}:${i}`)%pool.length]:c).join('');
  }
  const letters=[...new Set([...this.vocabulary.values()].flatMap(set=>[...set]).filter(w=>/^[a-z]+$/.test(w)).join(''))];
  const pool=letters.length>=6?letters:'etaoinshrdlu'.split('');
  return [...word].map((c,i)=>/[a-z]/.test(c)?pool[this.random(`${word}:${i}`)%pool.length]:c).join('');
 }
 // Pass 2: rewrite.
 apply(text,mask) {
  let out='';
  for(const token of tokens(text,mask)) {
   const bucket=!token.protected&&bucketOf(token);
   if(!bucket){out+=token.text;continue;}
   const key=token.kind==='han'?simplifiedHan(token.key):token.key;
   let mapped=this.maps.get(bucket)?.get(key)??key;
   if(token.kind==='han'&&key!==token.text)mapped=traditionalHan(mapped);
   if(token.word)mapped=restoreCase(token.text,mapped);
   // Rows are re-split by UTF-16 offsets: a case mapping that changes length
   // (ß, İ) falls back to a keyed pseudo-word of the original length.
   if(mapped.length!==token.text.length)mapped=[...Array(token.text.length)].map((_,i)=>'etaoinshrdlu'[this.random(`${token.key}:${i}`)%12]).join('');
   out+=mapped;
  }
  return out;
 }
}
function bucketOf(token) {
 if(token.kind==='han')return `han:${hanClass(simplifiedHan(token.text))}`;
 if(['hira','kata','hangul'].includes(token.kind)||token.kind?.startsWith('char:'))return token.kind;
 if(token.word)return token.kind==='letter'?`word:${[...token.key].length}`:`word:${token.kind}:${[...token.key].length}`;
 return null;
}
function restoreCase(original,mapped) {
 const a=[...original],b=[...mapped];
 return b.map((c,i)=>{if(!a[i]||a[i]===a[i].toLowerCase())return c;const upper=c.toUpperCase();return upper.length===c.length?upper:c;}).join('');
}
// Characters (Han, kana, Hangul) and words (other letters), with protection.
function* tokens(text,mask) {
 const chars=[...text];let offset=0,i=0;
 const units=chars.map(c=>{const start=offset;offset+=c.length;return {c,start};});
 while(i<units.length) {
  const {c,start}=units[i],k=kind(c),isProtected=mask?.[start]===true;
  if(k==='letter'||k?.startsWith('alpha:')) {
   let j=i,word='';while(j<units.length&&kind(units[j].c)===k&&(mask?.[units[j].start]===true)===isProtected){word+=units[j].c;j++;}
   yield {text:word,key:word.toLowerCase(),word:true,kind:k,protected:isProtected};i=j;continue;
  }
  yield {text:c,key:c,kind:k,protected:isProtected||!k};i++;
 }
}

// Protected spans of one row: metadata names, credit/notice rows, performer labels.
// Case folding that keeps every UTF-16 offset.
const fold=text=>{const lower=text.toLowerCase();return lower.length===text.length?lower:text;};
function rowMask(text,phrases) {
 const mask=new Array(text.length).fill(false);
 const protect=(from,to)=>{for(let i=from;i<to;i++)mask[i]=true;};
 const trimmed=text.trim();
 if(!trimmed)return mask;
 try{if(classifyLyricNotice(trimmed)){protect(0,text.length);return mask;}}catch{}
 const label=/^\s*([^:：]{1,16}?)\s*[:：]/u.exec(text);
 if(label) {
  let role=false;try{role=isProductionRole(creditLabelKey(label[1]));}catch{}
  if(role){protect(0,text.length);return mask;}
  if([...label[1]].length<=8)protect(0,label[0].length);
 }
 // Sung names differ in case from catalog names ("Viva La Vida" / "viva la vida").
 const folded=fold(text);
 for(const phrase of phrases){const key=fold(phrase);let at=folded.indexOf(key);while(at>=0){protect(at,at+key.length);at=folded.indexOf(key,at+key.length);}}
 return mask;
}

// One lyric sheet: rows of markup and text. Text is rewritten across the
// row's segments as one string so a word split by timing tokens maps once.
function rewriteSheet(sheet,phrases,permuter,phase,singleTitle) {
 return sheet.split('\n').map(row=>{
  const parts=splitRow(row.replace(/\r$/,'')),cr=row.endsWith('\r')?'\r':'';
  const text=parts.filter(p=>p.text!==undefined).map(p=>p.text).join('');
  if(!text)return row;
  // Single characters are too common to exempt in performed rows. Preserve
  // the exact title tag and the first glyph of a time-zero title credit.
  if(singleTitle&&text.trim()===singleTitle&&/^\s*\[ti:/i.test(row))return row;
  // A provider can spell a metadata title with a compatibility numeral
  // ([ti:星光Ⅱ] vs 星光II). Never normalize offsets in performed rows.
  if(/^\[ti:/i.test(row)&&phrases.some(name=>fold(name.normalize('NFKC'))===fold(text.trim().normalize('NFKC'))))return row;
  const mask=rowMask(text,phrases);
  if(singleTitle&&/^\[0,\d+\]/.test(row)&&text.startsWith(singleTitle+' ')
    &&phrases.some(name=>text.endsWith(' - '+name)))mask[0]=true;
  if(phase==='learn'){permuter.learn(text,mask);return row;}
  const rewritten=permuter.apply(text,mask);
  let at=0;
  return parts.map(p=>{if(p.markup!==undefined)return p.markup;const piece=rewritten.slice(at,at+p.text.length);at+=p.text.length;return piece;}).join('')+cr;
 }).join('\n');
}

// --- provider envelopes ---
function qrcSheet(hex) {
 if(typeof hex!=='string'||hex.length<32||hex.length%16||!/^[0-9A-Fa-f]+$/.test(hex))return null;
 try{return decryptQRC(hex);}catch{return null;}
}
const xmlEscape=text=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const xmlUnescape=text=>text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_,e)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[e.toLowerCase()]
 ??String.fromCodePoint(e[1].toLowerCase()==='x'?parseInt(e.slice(2),16):Number(e.slice(1))));
function rewriteQRCPlain(raw,rewrite) {
 // QRC XML keeps its sheet in LyricContent; a plain decrypted LRC is the sheet itself.
 if(!/<QrcInfos/i.test(raw))return rewrite(raw);
 return raw.replace(/(LyricContent=")([^"]*)(")/,(_,a,body,c)=>a+xmlEscape(rewrite(xmlUnescape(body)))+c);
}
function encodeKRC(text) {
 const compressed=deflateSync(Buffer.from(text,'utf8'));
 return Buffer.concat([Buffer.from('krc1','ascii'),Buffer.from(compressed.map((byte,i)=>byte^KRC_CODEC[i%16]))]).toString('base64');
}
// The KRC [language:…] header is base64 JSON holding translation and
// romanization tracks, which the backend never reads (parseKRC skips tag
// rows), so every one is emptied. A header that is not a row of its own
// cannot be emptied and refuses the recording. The same holds for Kugou's
// base64 LRC sheets, which can carry the header too.
const KRC_HEADERS=/^\[language:[^\]\r\n]*\](?=\r?$)/gm,KRC_HEADER_TEXT=/\[language:[^\]]/i;
function rewriteKRC(text,rewrite) {
 const emptied=text.replace(KRC_HEADERS,'[language:]');
 if(KRC_HEADER_TEXT.test(emptied))throw new UnredactableResponse('a Kugou [language:] header that is not a row of its own cannot be emptied');
 return rewrite(emptied);
}
// A stored KRC sheet holds only empty headers.
function assertKRCHeader(text,host) {
 if(KRC_HEADER_TEXT.test(text))throw new UnredactableResponse(`a Kugou [language:] header from ${host} that is not empty; re-record this case`);
}

// Kugou's `content` is a KRC sheet or a base64 LRC; anything else is not a sheet.
function kugouSheet(value) {
 const krc=decodeKRC(value);if(krc!=null)return {krc};
 const text=Buffer.from(value,'base64').toString('utf8');
 return Buffer.from(text,'utf8').toString('base64')===value?{text}:null;
}
// Visit every performed-text field of one provider response.
function visitLyrics(host,json,rewrite) {
 const walk=(value,parentKey)=>{
  if(Array.isArray(value))return value.map(item=>walk(item,parentKey));
  if(!value||typeof value!=='object')return value;
  const out={};
  for(const [key,item] of Object.entries(value)) {
   if(dropped(host,key,parentKey))continue;
   if(typeof item==='string'&&item) {
    if(LYRIC_HOSTS.netease.test(host)&&key==='lyric'&&NETEASE_SHEETS.has(parentKey)){out[key]=rewrite(item);continue;}
    if(LYRIC_HOSTS.lrclib.test(host)&&(key==='syncedLyrics'||key==='plainLyrics')){out[key]=rewrite(item);continue;}
    if(LYRIC_HOSTS.qq.test(host)){const sheet=qrcSheet(item);if(sheet!=null){out[key]=encryptQRC(rewriteQRCPlain(sheet,rewrite));continue;}}
    if(LYRIC_HOSTS.kugou.test(host)&&key==='content') {
     const sheet=kugouSheet(item);
     if(sheet?.krc!=null){out[key]=encodeKRC(rewriteKRC(sheet.krc,rewrite));continue;}
     if(sheet?.text!=null){out[key]=Buffer.from(rewriteKRC(sheet.text,rewrite),'utf8').toString('base64');continue;}
    }
   }
   out[key]=walk(item,key);
  }
  return out;
 };
 return walk(json,null);
}
// Every metadata string in the recording: names that may also be sung.
function metadataPhrases(interactions,request) {
 const phrases=new Set();
 // Sheets often write a name in the other Chinese script (孫楠 / 孙楠), so both forms stay.
 const add=value=>{if(typeof value!=='string')return;const v=value.trim();
  if([...v].length>=2&&[...v].length<=120&&/\p{L}/u.test(v))for(const form of [v,chinese.sify(v),chinese.tify(v)])phrases.add(form);};
 const r=request?.recording?.metadata??request?.recording??request??{};
 [r.title,r.artist,r.album,...(r.artists??[])].forEach(add);
 for(const entry of interactions) {
  const json=parseJSON(entry);if(!json)continue;
  const host=hostOf(entry.url);
  // Names only: a short string in any other field may be a lyric snippet.
  for(const {path,value} of strings(host,json))if(isMetadataField(host,path))add(value);
 }
 // Longest first, so a title wins over a shorter name inside it.
 return [...phrases].sort((a,b)=>b.length-a.length);
}
function isLyricField(host,key,parentKey,value) {
 if(typeof value!=='string')return false;
 if(LYRIC_HOSTS.netease.test(host)&&key==='lyric'&&NETEASE_SHEETS.has(parentKey))return true;
 if(LYRIC_HOSTS.lrclib.test(host)&&(key==='syncedLyrics'||key==='plainLyrics'))return true;
 if(LYRIC_HOSTS.kugou.test(host)&&key==='content')return kugouSheet(value)!=null;
 if(LYRIC_HOSTS.qq.test(host)&&qrcSheet(value)!=null)return true;
 return false;
}
const hostOf=url=>{try{return new URL(url).host;}catch{return '';}};
const providerOf=host=>Object.keys(LYRIC_HOSTS).find(name=>LYRIC_HOSTS[name].test(host));
const isMetadataField=(host,path)=>METADATA_HOSTS.test(host)||Boolean(METADATA_PATHS[providerOf(host)]?.test(path));
// Every string of a response body with its path (array items as [], numbered
// keys as N), skipping the fields the rules drop.
function* strings(host,value,path='$',key=null,parentKey=null) {
 if(Array.isArray(value)){for(const item of value)yield* strings(host,item,`${path}[]`,key,parentKey);return;}
 if(value&&typeof value==='object') {
  for(const [k,item] of Object.entries(value))if(!dropped(host,k,key))yield* strings(host,item,`${path}.${/^\d+$/.test(k)?'N':k.replace(/_\d+$/,'_N')}`,k,key);
  return;
 }
 if(typeof value==='string')yield {path,key,parentKey,value};
}
function parseJSON(entry) {
 if(entry.error||entry.status==null)return null;
 try{return JSON.parse(decodeBody(entry).toString('utf8'));}catch{return null;}
}

export class UnredactableResponse extends Error {}
// Redact a finished recording's interactions. Returns new interactions.
export function redactInteractions(interactions,{request,key=randomBytes(32)}={}) {
 interactions=interactions.map(entry=>{
  const host=hostOf(entry.url);
  if(entry.error||entry.status==null||METADATA_HOSTS.test(host))return entry;
  if(!providerOf(host))throw new UnredactableResponse(`no redaction rule for ${host}; add one to scripts/lib/lyric-redaction.mjs before recording this case`);
  if(parseJSON(entry)!=null||decodeBody(entry).length===0)return entry;
  if(entry.status<400)throw new UnredactableResponse(`non-JSON response from ${host} cannot be checked for lyric text`);
  // An error page cannot be checked either; its status and timing are what a replay needs.
  const {body,bodyBase64,...rest}=entry;return {...rest,body:''};
 });
 // Only names that actually occur in a sheet need protecting.
 const sheets=[];
 for(const entry of interactions){const json=parseJSON(entry);if(json)visitLyrics(hostOf(entry.url),json,sheet=>{sheets.push(sheet);return sheet;});}
 // A QRC heading may split a metadata name across several timed tokens.
 const corpus=fold(sheets.join('\n').replace(new RegExp(TIMING_TOKEN.source,'g'),'').normalize('NFKC'));
 const phrases=metadataPhrases(interactions,request).filter(phrase=>corpus.includes(fold(phrase.normalize('NFKC'))));
 const title=request?.recording?.metadata?.title;
 const singleTitle=typeof title==='string'&&/^\p{Script=Han}$/u.test(title)?title:null;
 const permuter=new Permuter(key);
 // Original rows the rewrite changed: none of them may survive anywhere.
 const secrets=new Map(),verbatim=new Set();
 const rewriteAll=phase=>interactions.map(entry=>{
  const json=parseJSON(entry);if(!json)return entry;
  const host=hostOf(entry.url);
  const rewritten=visitLyrics(host,json,sheet=>{
   const out=rewriteSheet(sheet,phrases,permuter,phase,singleTitle);
   if(phase==='apply'){const kept=new Set(performedRows(out).map(row=>row.key));for(const row of performedRows(sheet))kept.has(row.key)?verbatim.add(row.key):secrets.set(row.key,row.text);}
   return out;
  });
  if(phase==='learn')return entry;
  const {bodyBase64,...rest}=entry;
  return {...rest,body:JSON.stringify(rewritten)};
 });
 rewriteAll('learn');permuter.seal();
 const redacted=rewriteAll('apply');
 assertReviewedText(redacted);
 assertNoPerformedText(redacted,publicRowsRemoved(secrets,verbatim,interactions));
 return redacted;
}

// Fail closed. A provider field the rules above do not know (as LRCLIB's
// lyricsfile once was) would otherwise carry the original words into the
// repository. Every string of every response, and the decoded form of QRC,
// KRC and base64 strings, is searched for each original row the rewrite
// changed, ignoring whitespace.
const SECRET_ROW_LETTERS=6;
const letterCount=text=>(text.match(/\p{L}/gu)??[]).length;
const compact=text=>text.replace(/\s+/gu,'');
function performedRows(sheet) {
 return sheet.split(/\r?\n/).map(row=>{const text=splitRow(row).filter(part=>part.text!=null).map(part=>part.text).join('').trim();return {text,key:compact(text).normalize('NFC')};}).filter(row=>row.key);
}
// A secret must be unlikely to arise by chance: word swaps can turn some other
// word into a one-word row ("Anymore"), so spaced-word rows need three words.
function secretShape(text) {
 if(letterCount(text)<SECRET_ROW_LETTERS)return false;
 const spaced=[...text].some(char=>{const k=kind(char);return k==='letter'||k?.startsWith('alpha:');});
 return !spaced||(text.match(/[\p{L}\p{M}]+/gu)??[]).length>=3;
}
function decodedForms(value) {
 const forms=[value];
 const qrc=qrcSheet(value);if(qrc!=null)forms.push(qrc,xmlUnescape(qrc));
 const krc=decodeKRC(value);if(krc!=null)forms.push(krc);
 if(value.length>=24&&/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
  const text=Buffer.from(value,'base64').toString('utf8');
  if(Buffer.from(text,'utf8').toString('base64')===value)forms.push(text);
 }
 return forms;
}
// A row is public when a row a rule kept verbatim in some sheet (credits,
// notices, sung names) contains it, or when a short name, title, alias or
// album field quotes it (小幸运（原来你是我最想留住的幸运）). Long fields, and
// fields with other names, stay searched: they are how a lyric copy arrives.
function publicRowsRemoved(secrets,verbatim,interactions) {
 const quoted=[];
 for(const entry of interactions) {
  const json=parseJSON(entry);if(!json)continue;
  const host=hostOf(entry.url);
  for(const {path,value} of strings(host,json))if(isMetadataField(host,path)&&value.length<=120)quoted.push(compact(value).normalize('NFC'));
 }
 const published=[...verbatim,...quoted];
 return new Set([...secrets].filter(([row,text])=>secretShape(text)&&!published.some(value=>value.includes(row))).map(([row])=>row));
}
// Words with letters on both sides of a space, or any non-ASCII letter: prose,
// not an ID, token, URL or code. Encoded strings are judged by their decoded text.
const isText=value=>letterCount(value)>=4&&(/[^\x00-\x7f]/u.test(value)||/\p{L}\s+\p{L}/u.test(value));
function assertReviewedText(entries) {
 for(const entry of entries) {
  const host=hostOf(entry.url),provider=providerOf(host);
  const json=provider?parseJSON(entry):null;if(!json)continue;
  for(const {path,key,parentKey,value} of strings(host,json)) {
   // NetEase's fixed no-artist status. Never allow arbitrary error prose.
   if(provider==='netease'&&path==='$.message'&&value==='无相关艺人')continue;
   if(!decodedForms(value).some(isText)||isLyricField(host,key,parentKey,value)||isMetadataField(host,path)||REVIEWED_TEXT[provider].test(path))continue;
   throw new UnredactableResponse(`unreviewed text in ${path} of a ${host} response; drop the field if the backend never reads it, or add it to METADATA_PATHS or REVIEWED_TEXT in scripts/lib/lyric-redaction.mjs`);
  }
 }
}
function assertNoPerformedText(entries,secrets) {
 if(!secrets.size)return;
 for(const entry of entries) {
  if(entry.error||entry.status==null)continue;
  const json=parseJSON(entry),strings=[];
  if(json){const walk=(value,path)=>{if(typeof value==='string')strings.push([path,decodedForms(value)]);else if(value&&typeof value==='object')for(const [k,v] of Object.entries(value))walk(v,Array.isArray(value)?`${path}[]`:`${path}.${k}`);};walk(json,'$');}
  else strings.push(['body',[decodeBody(entry).toString('utf8')]]);
  const haystack=compact(strings.map(([,forms])=>forms.join('\u0000')).join('\u0000')).normalize('NFC');
  for(const row of secrets) {
   if(!haystack.includes(row))continue;
   const field=strings.find(([,forms])=>forms.some(form=>compact(form).normalize('NFC').includes(row)))?.[0]??'?';
   throw new UnredactableResponse(`performed lyric text survives redaction in ${field} of a ${hostOf(entry.url)} response; add a rule for that field to scripts/lib/lyric-redaction.mjs`);
  }
 }
}
// A stored recording against the current rules: no field they drop, no KRC
// header outside its rebuilt shape and no unreviewed text. (Rows can be
// compared with the originals only while recording.)
export function assertRecordingRedacted(interactions) {
 for(const entry of interactions) {
  const host=hostOf(entry.url);
  if(entry.error||entry.status==null||METADATA_HOSTS.test(host))continue;
  if(!providerOf(host))throw new UnredactableResponse(`a response from ${host}, which has no redaction rule`);
  const json=parseJSON(entry);
  if(!json){if(decodeBody(entry).length)throw new UnredactableResponse(`a non-JSON body from ${host} that the redactor would not store`);continue;}
  const walk=(value,path,parentKey)=>{
   if(Array.isArray(value))return value.forEach(item=>walk(item,`${path}[]`,parentKey));
   if(!value||typeof value!=='object')return;
   for(const [key,item] of Object.entries(value)) {
    if(dropped(host,key,parentKey))throw new UnredactableResponse(`${path}.${key} of a ${host} response is a field the redaction rules drop; re-record this case`);
    if(LYRIC_HOSTS.kugou.test(host)&&key==='content'&&typeof item==='string'){const sheet=kugouSheet(item);if(sheet)assertKRCHeader(sheet.krc??sheet.text,host);}
    walk(item,`${path}.${key}`,key);
   }
  };
  walk(json,'$',null);
 }
 assertReviewedText(interactions);
}
export function redactor(interactions,{request}) {
 return {interactions:redactInteractions(interactions,{request}),redaction:{version:REDACTION_VERSION,
  policy:'performed words permuted within this recording under a discarded key; metadata, credits, notices, timing and structure verbatim'}};
}
