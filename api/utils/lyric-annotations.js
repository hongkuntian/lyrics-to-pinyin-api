import {createRequire} from 'node:module';
import {revalidatedVocalLine} from './vocal-timing.js';
import {classifyLyricNotice} from './lyric-notices.js';
import {creditLabelKey,ambiguousProductionRoles as ambiguousRoles,isProductionRole,isCreditBlockContributor} from './lyric-credit-policy.js';
import {sameHeadingTitle as sameDescribedHeading,namesOtherWork,namesLatinEdition,editionlessTitle} from './recording-title.js';
import {pinyin} from 'pinyin-pro';
import {simplifyRecordingScript} from './recording-script.js';
const require=createRequire(import.meta.url);
const roster=require('../data/lyric-performers.json');
export const LYRIC_NORMALIZATION_VERSION='lyric-annotations-3';
export const LYRIC_SELECTION_REVISION='lyrics-selection-2026-09-30-storefront-1';
export const reviewedSpeakerLabels=catalogID=>roster.reviewedRecordings[catalogID]??{};

// Raw and durable public DTOs share the same visible occurrence identity.
// Canonical source rows, hidden turns and provenance remain in metadata.
export function publicLyricStructure(structure) {
  if(!['lyric-annotations-1','lyric-annotations-2',LYRIC_NORMALIZATION_VERSION].includes(structure?.version))return null;
  return {version:'source-speakers-1',speakers:structure.speakers,
    occurrences:structure.occurrences.map(o=>({sourceID:o.sourceID,sourceText:o.lyricText,
      lyricText:o.lyricText,speakerID:o.speakerID,startsTurn:false,sourcePrefix:''}))};
}
export function publicRawLyrics(response) {
  if(response?.metadata?.lyric_structure?.version===LYRIC_NORMALIZATION_VERSION&&!validLyricStructure(response.metadata.lyric_structure,response.lines??[]))return response;
  const structure=publicLyricStructure(response?.metadata?.lyric_structure);
  // Preserve response object identity: verified provider evidence is held in a
  // server-only WeakMap and must survive this additive wire projection.
  if(structure)response.lyric_structure=structure;
  return response;
}

// Normalize labels for comparison only. Never rewrite the sung words.
const labelKey=creditLabelKey;
// A whole-row recording code may omit the ISRC label. Never match a code
// embedded in prose, a partial code, or a different numeric identifier.
const isrcPattern=/^\s*(?:ISRC\s*[:：]?\s*)?([A-Z]{2}-?[A-Z0-9]{3}-?[0-9]{2}-?[0-9](?:-?[0-9]){4})\s*$/iu;
function recordingCode(text) {
  if(text.length>80 || /[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return null;
  return text.normalize('NFKC').match(isrcPattern)?.[1]??null;
}
const sourceCredit=/^取材自歌曲[《〈].+[》〉]\s*[（(]\s*[词詞]\s*[:：].+曲\s*[:：].+[）)]$/u;
const wrappedInstrumentals=new Set(['music','instrumental','interlude','intro','outro','间奏','前奏','尾奏','伴奏','纯音乐']);
const isInstrumentalMarker=text=>{
  if(instrumental.test(text))return true;
  if(/[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return false;
  const key=labelKey(text);
  return ((key.startsWith('(')&&key.endsWith(')'))||(key.startsWith('[')&&key.endsWith(']'))
    ||(key.startsWith('【')&&key.endsWith('】')))&&wrappedInstrumentals.has(key.slice(1,-1));
};
const instrumental=/^(?:纯音乐[，,。\s]*(?:请欣赏)?|純音樂[，,。\s]*(?:請欣賞)?|instrumental)[。.!\s]*$/iu;
// Provider placeholders describe a break, not performed words. Keep notes
// embedded in actual lyrics; presentation owns the instrumental indicator.
const musicNotes=/^[♩♪♫♬🎵🎶\s\uFE0E\uFE0F]+$/u;
export const isMusicNotePlaceholder=text=>typeof text==='string' && musicNotes.test(text.trim());
const genericLabels=new Map([['合','All'],['合唱','All'],['齐唱','All'],['男女','All'],['all','All'],['chorus','All'],
  ['男','Male'],['女','Female'],['male','Male'],['female','Female']]);

// A cue annotation must name its referenced performer, not merely repeat the
// bracket/colon label on an arbitrary source row. Canonical names, the captured
// source-label components and reviewed member aliases provide bounded context.
function speakerLabelMatches(speaker,label) {
  if(labelKey(speaker.sourceLabel)===labelKey(label))return true;
  const generic=genericLabels.get(labelKey(speaker.sourceLabel));
  if(generic===speaker.displayName)return genericLabels.get(labelKey(label))===generic;
  const names=speaker.displayName.split(' / '),parts=speaker.sourceLabel.split(/\s*[/／&、]\s*/u),aliases=new Map();
  names.forEach((name,i)=>{
    aliases.set(labelKey(name),name);
    if(parts.length===names.length)aliases.set(labelKey(parts[i]),name);
    for(const artist of roster.artists)for(const member of artist.members??[])
      if(labelKey(member.name)===labelKey(name))for(const alias of member.aliases??[])aliases.set(labelKey(alias),name);
  });
  const matched=namedPerformers(label,aliases);
  return matched!==null&&labelKey(matched.join(' / '))===labelKey(speaker.displayName);
}

export function performerAliases({artist='',catalogID,performers=[]}={}) {
  const result=new Map();
  const add=(name,aliases=[])=>{for(const alias of [name,...aliases]) if(alias?.trim()) result.set(labelKey(alias),name);};
  // Callers may pass explicitly structured performer identities. No lyric-text
  // name inference, title-based guessing, or unbounded profile lookup occurs.
  for(const p of performers) if(typeof p?.name==='string') add(p.name,p.aliases??[]);
  if(artist.trim()) {
    add(artist);
    for(const name of artist.split(/\s+(?:&|feat\.?|ft\.?)\s+|、/iu)) add(name.trim());
  }
  const group=roster.artists.find(a=>a.names.some(name=>labelKey(name)===labelKey(artist)));
  for(const member of group?.members??[]) add(member.name,member.aliases);
  for(const [source,name] of Object.entries(roster.reviewedRecordings[catalogID]??{})) add(name,[source]);
  return result;
}

function labelPrefix(text) {
  if(/[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return null;
  const bracket=text.match(/^(?:\[([^\]]{1,120})\]|【([^】]{1,120})】|\(([^)]{1,120})\)|（([^）]{1,120})）)[ \t]*(?:[:：][ \t]*)?/u);
  if(bracket) return {label:bracket.slice(1).find(Boolean).trim(),prefix:bracket[0],body:text.slice(bracket[0].length)};
  const colon=text.match(/^([^:：\r\n]{1,120})[:：][ \t]*/u);
  return colon?{label:colon[1].trim(),prefix:colon[0],body:text.slice(colon[0].length)}:null;
}
function namedPerformers(label,aliases) {
  const parts=label.split(/\s*[/／&、]\s*/u);
  const names=parts.map(part=>aliases.get(labelKey(part)));
  return names.length && names.every(Boolean)?[...new Set(names)]:null;
}
function cuePerformers(prefix,aliases) {
  if(!prefix)return null;
  if(ambiguousRoles.has(labelKey(prefix.label))&&isCreditBlockContributor(prefix.body))return null;
  const names=prefix.label.split(/\s*[/／&、]\s*/u).map(part=>{
    const key=labelKey(part);
    return aliases.get(key)??genericLabels.get(key)
      ?? (/^\p{Script=Han}$/u.test(key)&&!isProductionRole(key)?part.trim():null);
  });
  return names.length&&names.every(Boolean)?[...new Set(names)]:null;
}
function creditRole(text,aliases) {
  if(/[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return null;
  if(sourceCredit.test(text)) return 'source_credit';
  if(recordingCode(text)) return 'production_credit';
  const parts=text.match(/^([^:：]+)[:：](.*)$/u);
  if(!parts || parts[1].length>120 || !parts[2].trim()) return null;
  const key=labelKey(parts[1]);
  if(ambiguousRoles.has(key)) {
    // Explicit Chinese/English backing-vocal role plus a compact roster; an
    // unlabelled sung chorus and long spoken sentences are not production credits.
    const roster=parts[2].trim();
    const compactNames=/^[\p{Script=Han}]{2,4}(?:[ 、/／&,，]+[\p{Script=Han}]{2,4})+$/u.test(roster);
    return namedPerformers(roster,aliases) || (key!=='chorus' && compactNames)?'production_credit':null;
  }
  return isProductionRole(key)&&!namedPerformers(parts[1],aliases)?'production_credit':null;
}

const performanceRoles=new Set(['男声','女声','戏腔']);
const surnames=new Set('赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛范彭鲁韦马苗方俞任袁柳史唐费薛雷贺倪汤罗毕郝安常傅齐康伍余黄萧姚邵汪毛戴宋熊纪舒董梁杜阮蓝闵席季麻强贾江颜郭林钟徐邱骆高夏蔡田樊胡凌霍万程陆崔曾洪廖赖温庄叶刘黎白顾龙邓关石卢莫丁谭梅尹段侯单');
function documentPerformerAliases(lines,options,excluded=new Set()) {
  const aliases=performerAliases(options),prefixes=lines.map((line,index)=>excluded.has(index)?null:labelPrefix(line.text.trim()));
  const groups=new Map();
  const nameLike=label=>{
    const key=labelKey(label);
    if(/^[\p{Script=Han}]{1,4}$/u.test(key))return surnames.has([...key][0])&&!/[说唱问答]$/u.test(key);
    return /^\p{Lu}[\p{L}\p{M}'’.-]{0,23}$/u.test(label.normalize('NFKC'));
  };
  prefixes.forEach(prefix=>{
    if(!prefix||/[/／&、]/u.test(prefix.label))return;
    const key=labelKey(prefix.label);
    if(genericLabels.has(key)||isProductionRole(key)||(!aliases.has(key)&&!nameLike(prefix.label)))return;
    const group=groups.get(key)??{label:prefix.label,count:0,bodies:new Set(),standalone:false};
    group.count++;
    if(prefix.body.trim())group.bodies.add(labelKey(prefix.body));else group.standalone=true;
    groups.set(key,group);
  });
  const roster=new Set([...groups].filter(([key,group])=>aliases.has(key)
    ||group.count>=2&&(group.bodies.size>=2||group.standalone)).map(([key])=>key));
  const sequence=prefixes.filter(prefix=>prefix&&roster.has(labelKey(prefix.label)));
  const eligible=new Set(lines.flatMap((line,index)=>!excluded.has(index)&&line.text.trim()
    &&!isProductionRole(labelKey(prefixes[index]?.label??''))&&!classifyLyricNotice(line.text)
    &&!isInstrumentalMarker(line.text)&&!isMusicNotePlaceholder(line.text)?[index]:[]));
  const transitions=sequence.reduce((count,prefix,index)=>count+(index>0&&labelKey(sequence[index-1].label)!==labelKey(prefix.label)?1:0),0);
  // Sparse verse-start cues can corroborate each other through unlabelled
  // vocal continuations. Adjacent colon prose and metadata are not continuations.
  const continuedTurns=prefixes.flatMap((prefix,index)=>prefix&&roster.has(labelKey(prefix.label))
    &&!prefixes[index+1]&&eligible.has(index+1)&&!/[\r\n\v\f\u0085\u2028\u2029]/u.test(lines[index+1].text)
    ?[labelKey(prefix.label)]:[]);
  const continuedTransitions=continuedTurns.reduce((count,key,index)=>count+(index>0&&continuedTurns[index-1]!==key?1:0),0);
  if(roster.size>=2&&sequence.length>=4&&transitions>=2) {
    const inferred=sequence.length*2>=eligible.size?roster:continuedTransitions>=2?new Set(continuedTurns):new Set();
    for(const key of inferred)if(!aliases.has(key))aliases.set(key,groups.get(key).label);
  }
  for(const [key,name] of genericLabels)aliases.set(key,name);
  return aliases;
}
// A `Title - Artist` heading may carry a soundtrack description the song's
// title omits, or the other way round: `石楠小札 (《玉簟秋》电视剧燃心守护曲) - 丞磊`
// heads 石楠小札. Only a recognized description (bracket or dash) is set aside;
// a rendition, any other bracket or another work must still match.
const sameHeadingTitle=(value,title)=>sameDescribedHeading(value,title,labelKey);
// A heading that matches the title only once descriptions are set aside needs
// affirmative contributor evidence: its contributor side is the song's own
// credited names joined by credit separators, each whole name optionally
// followed by one bracketed romanization, `孙楠 (Sun nan)/韩红` for 孙楠 & 韩红.
// A romanization is the name's toneless pinyin (with the surname reading of
// its first character), so `孙楠 (Uncut)` is not one.
// The names are the provider's structured credits (`artists`); without them
// only the whole artist label counts, so `Earth, Wind & Fire` never lends
// `Fire`. Prose (`我还在等你`), a rendition (`丞磊 (伴奏)`), an edition
// (`丞磊 (Live)`) or a further title part keeps the line.
const headingCreditSeparator=/\s*(?:[/／&＆,，、]|\b(?:feat\.?|ft\.?|featuring|with)\s)\s*/giu;
const romanizedName=/\s*[(（]([\p{Script=Latin}][\p{Script=Latin}\s.'’-]*)[)）]$/u;
const latinKey=value=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z]/gu,'').replace(/v/gu,'u');
// A name is read as written and in Simplified script, since pinyin-pro's
// surname readings are Simplified (`單依純 (Shan Yichun)`).
function romanizes(latin,name) {
  const han=name.normalize('NFKC').trim();
  if(!/^\p{Script=Han}{1,8}$/u.test(han))return false;
  const key=latinKey(latin),simplified=simplifyRecordingScript(han);
  return [...new Set([han,/^\p{Script=Han}{1,8}$/u.test(simplified)?simplified:han])].some(text=>[{},{surname:'head'}]
    .some(options=>pinyin(text,{toneType:'none',type:'array',...options}).join('').replace(/ü/gu,'u').toLowerCase()===key));
}
function creditedContributor(value,options) {
  const structured=Array.isArray(options.artists)&&options.artists.length>0&&options.artists.every(name=>typeof name==='string'&&name.trim());
  const names=structured?options.artists:typeof options.artist==='string'?[options.artist]:[];
  const own=new Set(names.map(labelKey).filter(Boolean));
  if(typeof value!=='string'||!own.size)return false;
  const text=value.normalize('NFKC').trim();
  const named=part=>{
    if(own.has(labelKey(part)))return true;
    const match=part.match(romanizedName),name=match?part.slice(0,match.index).trim():'';
    return !!match&&!namesLatinEdition(match[1])&&own.has(labelKey(name))&&romanizes(match[1],name);
  };
  // Whole names between separators, read from the left (a name may itself
  // contain a separator).
  const cuts=[...[...text.matchAll(headingCreditSeparator)].map(m=>({left:m.index,right:m.index+m[0].length})),{left:text.length,right:null}];
  const memo=new Map();
  const from=start=>{
    if(!memo.has(start))memo.set(start,cuts.some(cut=>cut.left>start&&named(text.slice(start,cut.left).trim())&&(cut.right===null||from(cut.right))));
    return memo.get(start);
  };
  return from(0);
}
// Consume one opening title/header. Matching the title is enough: provider
// headings often use localized aliases or a different duet-credit spelling.
function openingHeadingIndex(lines,options,skipping=new Set(),protectedIndices=new Set()) {
  if(options.headingAlreadyRemoved||!options.title?.trim())return -1;
  // An edition title's plain name (`一剪梅 - 费玉清` heads 一剪梅 (重制版)),
  // only beside the song's own credited names.
  const plain=editionlessTitle(options.title),plainKey=plain===null?'':labelKey(plain);
  for(let i=0;i<lines.length;i++) {
    const text=(lines[i].text??'').trim();
    if(!text)continue;
    if(protectedIndices.has(i))return -1;
    if(labelKey(text)===labelKey(options.title))return i;
    const parts=[...text.normalize('NFKC').matchAll(/[-‐‑–—−|/／:：]/gu)];
    // A line quoting another work than the title's is another song's heading.
    if(!namesOtherWork(text,options.title)&&parts.some(match=>{
      const left=text.normalize('NFKC').slice(0,match.index),right=text.normalize('NFKC').slice(match.index+1);
      // The exact title with any contributor side, as before; the title once
      // descriptions are set aside only with the song's own credited names
      // (`Synthetic - 我还在等你` is a sung line, not a heading), in either
      // order.
      return labelKey(left)===labelKey(options.title)&&Boolean(labelKey(right))
        ||sameHeadingTitle(left,options.title)&&creditedContributor(right,options)
        ||sameHeadingTitle(right,options.title)&&(Boolean(options.artist)&&labelKey(left)===labelKey(options.artist)||creditedContributor(left,options))
        ||Boolean(plainKey)&&(labelKey(left)===plainKey&&creditedContributor(right,options)||labelKey(right)===plainKey&&creditedContributor(left,options));
    }))return i;
    if(!skipping.has(i))return -1;
  }
  return -1;
}
// A single-line `label: body` row with text on both sides of the colon.
const isEdgeColon=text=>{
  const parts=!/[\r\n\v\f\u0085\u2028\u2029]/u.test(text)&&text.match(/^([^:：]+)[:：](.*)$/u);
  return Boolean(parts&&parts[1].trim()&&parts[2].trim());
};
// A one-letter Han label reads as a singer's abbreviation (光 for 光良) even
// when the credit doesn't name that singer. Such a cue is weak when nothing
// else vouches for it: the letter is no credited, reviewed or recurring
// singer's name and no part label, and it labels no other row. QQ's 云之羽
// prints the bamboo flute's player as `萧：丁晓逵` (箫, misspelled with the
// surname) inside its opening credits; singers' letters recur (光, 曹).
function weakCueIndices(lines,aliases,cues,excluded=new Set()) {
  const prefixes=lines.map((line,index)=>excluded.has(index)?null:labelPrefix((line.text??'').trim()));
  const uses=new Map();
  for(const prefix of prefixes)for(const part of prefix?prefix.label.split(/\s*[/／&、]\s*/u):[])
    uses.set(labelKey(part),(uses.get(labelKey(part))??0)+1);
  return new Set([...cues].filter(i=>{
    const key=labelKey(prefixes[i]?.label??'');
    return /^\p{Script=Han}$/u.test(key)&&!aliases.has(key)&&uses.get(key)===1&&isEdgeColon((lines[i].text??'').trim());
  }));
}
// Short role labels can also introduce sung words. Require a compact personal
// name and corroboration from the surrounding credits, never a fixed header size.
// `weakCues` are protected cues that an edge credit block may still take.
export function lyricCreditRoles(lines,options={},protectedIndices=new Set(),weakCues=new Set()) {
  const aliases=performerAliases(options),result=new Map(),candidates=new Map();
  lines.forEach((line,i)=>{
    if(protectedIndices.has(i)) return;
    const text=(line.text??'').trim(),direct=creditRole(text,aliases);
    if(direct) {result.set(i,direct);return;}
    if(/[\r\n\v\f\u0085\u2028\u2029]/u.test(text))return;
    const parts=text.match(/^([^:：]+)[:：]\s*(.+)$/u);
    if(!parts) return;
    const key=labelKey(parts[1]),body=labelKey(parts[2]);
    if(!performanceRoles.has(key) && !ambiguousRoles.has(key)) return;
    const known=namedPerformers(parts[2].trim(),aliases);
    const name=body.replace(/(?:@[^\s@/／&,，、]+|[（(][a-z0-9][a-z0-9._-]{0,39}[）)])$/u,'');
    const personalName=/^[\p{Script=Han}]{2,4}$/u.test(name) && surnames.has([...name][0]);
    if(!known && !personalName && !(ambiguousRoles.has(key)&&isCreditBlockContributor(body))) return;
    if(performanceRoles.has(key) && known) result.set(i,'production_credit');
    else candidates.set(i,{key,body});
  });
  // Distinct adjacent roles naming the same performer establish a roster even
  // when the primary recording artist does not list that guest (e.g. 男声/戏腔).
  for(const [i,candidate] of candidates) {
    const next=candidates.get(i+1);
    if(performanceRoles.has(candidate.key) && next && performanceRoles.has(next.key)
      && candidate.key!==next.key && candidate.body===next.body) {
      result.set(i,'production_credit');result.set(i+1,'production_credit');
    }
  }
  let blockStart=0;
  while(blockStart<lines.length) {
    if(!result.has(blockStart)&&!candidates.has(blockStart)) {blockStart++;continue;}
    let blockEnd=blockStart,confirmed=0;
    while(blockEnd<lines.length&&(result.has(blockEnd)||candidates.has(blockEnd))) {
      if(result.get(blockEnd)==='production_credit')confirmed++;
      blockEnd++;
    }
    if(confirmed>=2)for(let index=blockStart;index<blockEnd;index++)
      if(candidates.has(index))result.set(index,'production_credit');
    blockStart=blockEnd;
  }
  // A colon row at a document edge is enough evidence of a credit, even for
  // unknown roles and names. Ordinary vocals bound the two runs. Keep this on
  // the shared classifier path so cache refresh and generation preflight agree.
  const skipped=new Set(lines.flatMap((line,i)=>{
    const text=(line.text??'').trim();
    return result.has(i)||classifyLyricNotice(text)||isInstrumentalMarker(text)||isMusicNotePlaceholder(text)
      ||(!protectedIndices.has(i)&&isEdgeColon(text))?[i]:[];
  }));
  const heading=openingHeadingIndex(lines,options,skipped,protectedIndices);
  if(heading>=0)result.set(heading,'recording_heading');
  const transparent=(text,i)=>result.has(i)||!text||classifyLyricNotice(text)||isInstrumentalMarker(text)||isMusicNotePlaceholder(text);
  // Do not erase an all-colon dialogue when there is no identifiable lyric body.
  const body=(i,weak)=>{
    const text=(lines[i].text??'').trim();
    return Boolean(text)&&(protectedIndices.has(i)&&(weak||!weakCues.has(i))||(!transparent(text,i)&&!isEdgeColon(text)));
  };
  const hasBody=lines.some((_,i)=>body(i,true));
  // A weak cue becomes a credit only beside another lyric body, so a sheet
  // whose only sung row is that cue keeps it.
  const hasOtherBody=lines.some((_,i)=>body(i,false));
  const filler=i=>{
    const text=(lines[i].text??'').trim();
    return !protectedIndices.has(i)&&(!text||classifyLyricNotice(text)||isInstrumentalMarker(text)||isMusicNotePlaceholder(text));
  };
  const inside=i=>i>=0&&i<lines.length;
  for(const direction of hasBody?[1,-1]:[]) {
    for(let i=direction===1?0:lines.length-1;inside(i);i+=direction) {
      // A weak cue (and any beside it) continues the block only when the
      // first row past them is a recognized credit or the opening heading.
      // Before a sung row, or an unknown colon row that may be sung, it
      // stays a cue.
      if(weakCues.has(i)) {
        let next=i;
        while(inside(next)&&(weakCues.has(next)||filler(next)))next+=direction;
        if(!hasOtherBody||!inside(next)||protectedIndices.has(next)||!result.has(next))break;
        for(let k=i;k!==next;k+=direction)if(weakCues.has(k))result.set(k,'production_credit');
        i=next-direction;continue;
      }
      if(protectedIndices.has(i))break;
      const text=(lines[i].text??'').trim();
      if(transparent(text,i))continue;
      if(!isEdgeColon(text))break;
      result.set(i,'production_credit');
    }
  }
  return result;
}

// A verified performer cue is parsed before metadata. Its body is performed
// text even when it happens to spell a complete credit or notice.
function performedCueIndices(lines,aliases,excluded=new Set()) {
  const prefixes=lines.map((line,index)=>excluded.has(index)?null:labelPrefix(line.text.trim()));
  return new Set(prefixes.flatMap((prefix,i)=>prefix&&!creditRole(lines[i].text.trim(),aliases)
    &&cuePerformers(prefix,aliases)?[i]:[]));
}
export function hasEmbeddedLyricCredits(response,options={}) {
  const lines=(response?.lines??[]).map(line=>({text:line.original??''}));
  const structure=response?.metadata?.lyric_structure;
  const context={artist:response?.song?.artist?.original??'',title:response?.song?.title?.original??'',
    headingAlreadyRemoved:response?.song_details?.credits?.some(c=>c.role==='Recording'),...options};
  // Public speaker IDs and unchecked prefix flags are not canonical evidence.
  const canonicalValid=validLyricStructure(structure,response?.lines??[]);
  const performedBodies=new Set(canonicalValid?structure.occurrences.flatMap((occurrence,index)=>occurrence.sourcePrefix?[index]:[]):[]);
  const aliases=documentPerformerAliases(lines,context,performedBodies);
  const protectedIndices=performedCueIndices(lines,aliases,performedBodies);
  const weakCues=weakCueIndices(lines,aliases,protectedIndices,performedBodies);
  const hasPrintedCues=protectedIndices.size>0;
  if(canonicalValid)
    structure.occurrences.forEach((o,i)=>{if(o.sourcePrefix)protectedIndices.add(i);});
  const canonicalCues=canonicalValid?new Set(structure.annotations.map(a=>a.sourceIndex)):new Set();
  return hasPrintedCues||lyricCreditRoles(lines,context,protectedIndices,weakCues).size>0
    ||lines.some((line,i)=>!protectedIndices.has(i)&&classifyLyricNotice(line.text))
    ||(Array.isArray(structure?.sourceRows)&&structure.sourceRows.some((row,i)=>!canonicalCues.has(i)&&classifyLyricNotice(row?.text)));
}

// Only a repeated Chinese^English provider convention is admitted. A stray
// caret, inline English sung phrase, mixed script target, or empty half stays intact.
export function separateProviderTranslation(data) {
  if(data.providerTranslation) return data;
  const rows=data.lines??[];
  const pairs=rows.map(row=>{
    const parts=row.text?.split('^');
    if(parts?.length!==2) return null;
    const [source,target]=parts.map(x=>x.trim());
    return /\p{Script=Han}/u.test(source) && !/[A-Za-z]/u.test(source)
      && /[A-Za-z]/u.test(target) && !/\p{Script=Han}/u.test(target)?{source,target}:null;
  });
  if(pairs.filter(Boolean).length<3 || pairs.filter(Boolean).length<rows.filter(r=>r.text?.trim()).length*.8) return data;
  return {...data,lines:rows.map((row,i)=>pairs[i]?revalidatedVocalLine(row,pairs[i].source):row),providerTranslation:{language:'en',
    source:data.source??'unknown',kind:'provider',lines:pairs.flatMap((pair,i)=>pair?[{sourceID:`L${String(i+1).padStart(4,'0')}`,
      sourceText:pair.source,text:pair.target,original:rows[i].text}]:[])}};
}

// Retain performed source rows and a positional map across repeated cleaning.
// Timing correction may change timestamps without changing the source wording.
export function normalizeLyricAnnotations(data,options={}) {
  if(!data) return null;
  const paired=separateProviderTranslation(data);
  const input=(paired.lines??[]).filter(line=>typeof line.text==='string');
  const previous=data.lyricStructure;
  const reusable=validLyricStructure(previous,input.map(line=>({original:line.text})));
  const sourceRows=reusable?previous.sourceRows:input.map(line=>({text:line.text,timestamp:Number.isFinite(line.timestamp)?line.timestamp:null}));
  const performedBodies=new Set(reusable?previous.occurrences.flatMap((occurrence,index)=>occurrence.sourcePrefix?[index]:[]):[]);
  const aliases=documentPerformerAliases(input,options,performedBodies);
  const protectedIndices=performedCueIndices(input,aliases,performedBodies);
  const weakCues=weakCueIndices(input,aliases,protectedIndices,performedBodies);
  if(reusable)previous.occurrences.forEach((o,i)=>{if(o.sourcePrefix)protectedIndices.add(i);});
  const creditRoles=lyricCreditRoles(input,{...options,headingAlreadyRemoved:reusable&&data.credits?.some(c=>c.role==='Recording')},protectedIndices,weakCues);
  const annotations=reusable?[...previous.annotations]:[];
  const speakers=reusable?previous.speakers.map(s=>({...s})):[];
  const speakerFor=(label,names)=>{
    const displayName=names.join(' / ');
    let speaker=speakers.find(s=>s.displayName===displayName&&speakerLabelMatches(s,label));
    if(!speaker) {speaker={id:`S${speakers.length+1}`,sourceLabel:label,displayName};speakers.push(speaker);}
    return speaker.id;
  };
  const canonicalCues=new Set(reusable?previous.annotations.map(a=>a.sourceIndex):protectedIndices);
  const lines=[],occurrences=[],translationInputs=[],credits=[...(data.credits??[])],
    removed=new Set(sourceRows.flatMap((row,i)=>!canonicalCues.has(i)&&classifyLyricNotice(row.text)?[i]:[]));
  let active=null,pendingTurn=false;
  input.forEach((line,i)=>{
    const original=reusable?previous.occurrences[i]:null;
    const sourceIndex=original?.sourceIndex??i,sourceText=original?.sourceText??line.text;
    const strippedPrefix=Boolean(original?.sourcePrefix);
    const text=/[\r\n\v\f\u0085\u2028\u2029]/u.test(line.text)?line.text:line.text.trim();
    // A protected cue is performed unless an edge block took it as a credit.
    const performed=protectedIndices.has(i)&&!creditRoles.has(i);
    const notice=performed?null:classifyLyricNotice(line.text);
    const role=performed?null:notice??creditRoles.get(i);
    if(!text || role || (!strippedPrefix && (isInstrumentalMarker(text) || isMusicNotePlaceholder(text)))) {
      if(role && !notice) {
        const match=text.match(/^([^:：]+)[:：]\s*(.+)$/u);
        const isrc=recordingCode(text);
        const credit={role:role==='recording_heading'?'Recording':isrc?'ISRC':match?.[1].trim()??'Source',contributors:isrc?[isrc]:match?match[2].split(/\s*[、/／&，,]\s*/u).filter(Boolean):[],
          source:data.source??'unknown',original:text};
        if(!credits.some(c=>c.original===text && c.source===credit.source)) credits.push(credit);
      }
      removed.add(sourceIndex);return;
    }
    const prefix=strippedPrefix?null:labelPrefix(text);
    const names=cuePerformers(prefix,aliases);
    let lyricText=text,sourcePrefix=original?.sourcePrefix??'',startsTurn=original?.startsTurn??false,removedPerformerPrefix;
    if(names) {
      active=speakerFor(prefix.label,names);pendingTurn=true;startsTurn=true;
      annotations.push({sourceIndex,kind:'performer_cue',speakerID:active,sourceLabel:prefix.label});
      lyricText=prefix.body.trim();sourcePrefix=sourceText.slice(0,sourceText.indexOf(text)+text.length-prefix.body.length+(prefix.body.match(/^\s*/u)?.[0]?.length??0));
      if(!lyricText) return;
      removedPerformerPrefix=line.text.slice(0,line.text.indexOf(text)+prefix.prefix.length);
    // A newly resolved cue owns its following rows until another actual turn.
    // An inherited speaker from an earlier partial pass must not undo it.
    } else if(original?.speakerID&&!pendingTurn&&(original.startsTurn||active===null)) active=original.speakerID;
    startsTurn=startsTurn||pendingTurn;pendingTurn=false;
    lines.push(revalidatedVocalLine(line,lyricText,{removedPerformerPrefix}));
    translationInputs.push(i);
    occurrences.push({sourceID:`L${String(lines.length).padStart(4,'0')}`,sourceIndex,sourceText,
      lyricText,sourcePrefix,speakerID:active,startsTurn});
  });
  // Credits and empty/instrumental markers have no hidden copy in a source
  // array. Keep performed speaker cues and remap positions after extraction.
  const retained=sourceRows.map((row,index)=>({row,index})).filter(({index})=>!removed.has(index));
  const positions=new Map(retained.map(({index},i)=>[index,i]));
  const translationByInput=new Map((paired.providerTranslation?.lines??[]).map(row=>[row.sourceID,row]));
  const providerLines=occurrences.flatMap((o,i)=>{
    // Translations address the current visible input, including on a repair
    // pass whose canonical source indices still contain hidden speaker rows.
    const row=translationByInput.get(`L${String(translationInputs[i]+1).padStart(4,'0')}`);
    return row?[{...row,sourceID:o.sourceID,sourceText:o.lyricText}]:[];
  });
  const providerTranslation=providerLines.length?{...paired.providerTranslation,lines:providerLines}:undefined;
  return {...data,lines,credits,...(paired.providerTranslation?{providerTranslation}:{}),lyricStructure:{version:LYRIC_NORMALIZATION_VERSION,
    sourceRows:retained.map(({row})=>row),annotations:annotations.filter(a=>positions.has(a.sourceIndex)).map(a=>({...a,sourceIndex:positions.get(a.sourceIndex)})),
    speakers,occurrences:occurrences.map(o=>({...o,sourceIndex:positions.get(o.sourceIndex)}))}};
}

export function validLyricStructure(structure,lines) {
  if(structure?.version!==LYRIC_NORMALIZATION_VERSION || !Array.isArray(structure.sourceRows)
    || structure.sourceRows.length>1000 || !Array.isArray(structure.speakers)
    || !Array.isArray(structure.annotations) || !Array.isArray(structure.occurrences)
    || structure.occurrences.length!==lines.length) return false;
  const text=value=>typeof value==='string' && value.length<=4000 && !/[\r\n\v\f\u0085\u2028\u2029]/u.test(value);
  if(structure.sourceRows.some(r=>!text(r?.text) || (r.timestamp!==null && !Number.isFinite(r.timestamp)))) return false;
  const ids=new Set();
  for(const speaker of structure.speakers) {
    if(!/^S[1-9]\d*$/u.test(speaker?.id??'') || ids.has(speaker.id)
      || !text(speaker.sourceLabel) || !speaker.sourceLabel || !text(speaker.displayName) || !speaker.displayName) return false;
    ids.add(speaker.id);
  }
  const index=value=>Number.isInteger(value) && value>=0 && value<structure.sourceRows.length;
  if(structure.annotations.some(a=>{
    if(!index(a?.sourceIndex)||a.kind!=='performer_cue'||!ids.has(a.speakerID)||!text(a.sourceLabel))return true;
    const parsed=labelPrefix(structure.sourceRows[a.sourceIndex].text.trim());
    const speaker=structure.speakers.find(s=>s.id===a.speakerID);
    return !parsed||labelKey(parsed.label)!==labelKey(a.sourceLabel)||!speakerLabelMatches(speaker,a.sourceLabel);
  }))return false;
  const prefixProof=o=>{
    if(!o.sourcePrefix)return true;
    const parsed=labelPrefix(o.sourceText.trim());
    if(!parsed||!o.speakerID||parsed.body.trim()!==o.lyricText)return false;
    const leading=o.sourceText.length-o.sourceText.trimStart().length;
    const length=leading+parsed.prefix.length+(parsed.body.match(/^\s*/u)?.[0].length??0);
    return o.sourcePrefix===o.sourceText.slice(0,length)
      &&structure.annotations.some(a=>a.sourceIndex===o.sourceIndex&&a.speakerID===o.speakerID
        &&labelKey(a.sourceLabel)===labelKey(parsed.label));
  };
  return structure.occurrences.every((o,i)=>index(o?.sourceIndex)
    && (!i || o.sourceIndex>structure.occurrences[i-1].sourceIndex)
    && o.sourceID===`L${String(i+1).padStart(4,'0')}` && o.lyricText===lines[i].original
    && o.sourceText===structure.sourceRows[o.sourceIndex].text && text(o.sourcePrefix)
    && o.sourceText.startsWith(o.sourcePrefix) && o.sourceText.slice(o.sourcePrefix.length).trim()===o.lyricText
    && (o.speakerID===null || ids.has(o.speakerID)) && typeof o.startsTurn==='boolean'
    && (!o.startsTurn || o.speakerID!==null) && prefixProof(o));
}
