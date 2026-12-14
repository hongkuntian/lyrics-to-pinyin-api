import {simplifyRecordingScript} from './recording-script.js';
export const sensitiveCredit=/\b(feat|ft|featuring|with|live|remaster(?:ed)?|instrumental|karaoke|acapella|cover|remix|demo|version|acoustic|reprise|edit|mix)\b|合唱|翻唱|原唱|客串|现场|現場|演唱会|演唱會|伴奏|重制|重製/iu;
const titleAnnotation=/\s*(?:\([^()[\]\r\n]*\)|\[[^()[\]\r\n]*\])/gu;
// Han wording that names another rendition, arrangement, language, voice or
// release. It is never a song role or a translated title.
const renditionWording='钢琴|鋼琴|古筝|古箏|古琴|二胡|琵琶|扬琴|揚琴|吉他|提琴|口琴|笛|箫|簫|唢呐|嗩吶|八音盒|音乐盒|音樂盒|萨克斯|薩克斯|交响|交響|管弦|弦乐|弦樂|器乐|器樂|民乐|民樂|轻音乐|輕音樂|纯音乐|純音樂|伴奏|伴唱|和声|和聲|人声|人聲|清唱|纯享|純享|配乐|配樂|演奏|变奏|變奏|背景|序曲|组曲|組曲|进行曲|進行曲|舞曲|串烧|串燒|混剪|混音|剪辑|剪輯|改编|改編|重编|重編|新编|新編|另编|另編|编曲|編曲|翻唱|原唱|翻自|重制|重製|重新|演绎|演繹|填词|填詞|改词|改詞|不插电|不插電|单声道|單聲道|立体声|立體聲|小样|小樣|试听|試聽|铃声|鈴聲|片段|选段|選段|节选|節選|卡司|完整|加速|减速|減速|慢速|倍速|降调|降調|升调|升調|说唱|說唱|摇滚|搖滾|电音|電音|爵士|现场|現場|演唱|合唱|对唱|對唱|独唱|獨唱|重唱|戏腔|戲腔|男声|男聲|女声|女聲|童声|童聲|男版|女版|粤语|粵語|国语|國語|英文|英语|英語|日文|日语|日語|韩文|韓文|韩语|韓語|中文|华语|華語|闽南|閩南|台语|台語|客家|方言|普通话|普通話|限量|限定|豪华|豪華|典藏|珍藏|精选|精選|复刻|復刻|单曲|單曲|抖音|卡拉|纯音|純音|风格|風格|版';
// Latin wording that names an edition, rendition, arrangement, language, take
// or release. A Han role description's other wording may not carry it. A word
// ends at Latin letters or digits only, so it also counts next to Han text
// (`主题曲KTV`, `Live版`).
const latinEdition=/(?<![\p{Script=Latin}\p{N}])(?:live|remaster(?:ed)?|re[\s-]?record(?:ed|ing)?|remix|mix(?:ed)?|version|ver|edition|edit(?:ed)?|mono(?:phonic)?|stereo(?:phonic)?|instrumental|karaoke|acoustic|a[\s-]?cap(?:p)?ella|demo|cover|reprise|clean|explicit|sped|speed|slowed|nightcore|daycore|pitch(?:ed)?|dub|surround|spatial|dolby|atmos|unplugged|reverb|lo-?fi|radio|extended|sessions?|medley|mashup|interlude|intro|outro|skit|bonus|prod|ost|theme|orchestral?|symphonic|symphony|philharmonic|piano|guitar|strings|violin|cello|quartet|ensemble|choir|chorus|lullaby|music\s*box|chiptune|8[\s-]?bit|jazz|bossa|english|chinese|mandarin|cantonese|japanese|korean|thai|vocals?|duet|solo|soundtrack|score|bgm|deluxe|anniversary|limited|expanded|special|dj|inst|instr|tv\s*size|short|ktv|off[\s-]?vocal|backing|minus\s*one|french|german|spanish|italian|portuguese|russian|vietnamese|indonesian|malay|hindi|arabic|alternate|outtake|rehearsal|takes?|redux|rework(?:ed)?|reimagined|revisited|encore|cuts?|style|uncut|unedited|excerpts?|cast)(?![\p{Script=Latin}\p{N}])/iu;
const medium='(?:动画电影|動畫電影|网络电影|網絡電影|电视连续剧|電視連續劇|网络剧|網絡劇|电视剧|電視劇|电影|電影|影视剧|影視劇|网剧|網劇|剧集|劇集|动画|動畫|游戏|遊戲)';
// A closed list of soundtrack song roles besides the theme roles. A role may
// be qualified by up to two words from a closed list, the role words
// themselves and a few mood words: `《玉簟秋》电视剧燃心守护曲`,
// `《入青云》影视剧宿命救赎曲`. Any other wording before the role
// (`重編故事曲`, `另錄故事曲`, a character's name) keeps the bracket part of
// the title.
const roleStem='(?:守护|守護|守望|守候|恸情|慟情|故事|印象|心动|心動|救赎|救贖|情深|推广|推廣|宣传|宣傳|角色|人物|情感|概念|告白|定情|相思|思念|回忆|回憶|宿命|命运|命運|群像|陪伴|治愈|治癒|温情|溫情|燃情|热血|熱血|虐心|甜蜜|誓约|誓約|情缘|情緣|离别|離別|告别|告別|江湖|成长|成長|青春|友情|爱情|愛情|亲情|親情)';
const songRole=`${roleStem}[曲歌]`;
const roleQualifier=`(?:${roleStem}|燃心|暖心|走心|深情|热辣|熱辣|欢乐|歡樂)`;
// One quoted work name, in any of the paired delimiters a description may
// quote a work with, the same in the bracket and dash forms.
const quoteText='[^《》「」『』"“”\\n]';
const pairedWork=`(?:《${quoteText}+》|「${quoteText}+」|『${quoteText}+』|"${quoteText}+"|“${quoteText}+”)`;
const workRole=`${medium}?${pairedWork}\\s*${medium}?${roleQualifier}{0,2}${songRole}`;
// A soundtrack description names a theme role (主题曲, 插曲...) or one work
// and a listed song role. Outside a quoted work name, a Han role description
// may not name a rendition, arrangement, language, voice, speed or release
// (`粤语主题曲`, `主题曲 钢琴版`, `泰语故事曲`, `变速故事曲`, `竖琴守护曲`) or a
// Latin edition: the whole bracket then stays part of the title. For the
// theme roles alone (主题曲, 片尾曲..., which production already read as
// informational), `中文` is the default language of a Han title
// (`《英雄联盟：双城之战》动画剧集中文主题曲`), `原声` names the soundtrack, and an
// episode (`第1话片尾曲`) or the work's own edition (`《Y》影集版片尾曲`, the series
// of a story also filmed) is not a rendition; the listed song roles get no
// such exemption (`《甲》中文守护曲` stays).
//
// A description quotes its works in a paired 《》, 「」, 『』, `"…"` or `“…”`
// (`《甲》电视剧主题曲`, `電影"甲"片尾曲`, `From "Alpha"`). In a role
// description each quoted work is followed by its own role before the next
// quote (`《萌三国》网游主题曲|《微微一笑很倾城》电视剧插曲`). A quote with no role
// after it (`主题曲 “粤语”`), an unpaired delimiter, or any other quote or
// bracket mark outside a work's name (【】, 〈〉, an opening ‘) keeps the whole
// bracket part of the title, in every description form. A closing ’ alone is
// an apostrophe (`From the Motion Picture Ocean’s Eleven`).
const latinDescription=/^(?:from\s+.+|(?:love\s+)?theme\s+(?:song\s+)?from\s+.+)$/iu;
// Douyin's `抖音热歌` (a trending-song label) is a description on its own.
const douyinDescription=/^抖音[热熱]歌$/u;
const roleDescription=new RegExp(`^(?:.*(?:主题曲|主題曲|插曲|片尾曲|片頭曲|片头曲|主题歌|主題歌).*|${workRole})$`,'u');
// `72b57db`'s descriptions, read exactly as it did (any bracket naming a theme
// role, no quoting or rendition rule): NetEase's routing reads titles with it.
const productionTitleDescription=/^(?:from\s+.+|(?:love\s+)?theme\s+(?:song\s+)?from\s+.+|.*(?:主题曲|主題曲|插曲|片尾曲|片頭曲|片头曲|主题歌|主題歌).*|抖音[热熱]歌)$/iu;
const workQuote=new RegExp(`《(${quoteText}+)》|「(${quoteText}+)」|『(${quoteText}+)』|"(${quoteText}+)"|“(${quoteText}+)”`,'gu');
const quoteMark=/[《》「」『』"“”【】〈〉‘]/u;
const quotedName=match=>match[1]??match[2]??match[3]??match[4]??match[5];
// A text with its quoted work names set aside.
export const withoutWorks=value=>value.replace(workQuote,' ');
const roleWord=new RegExp(`主题曲|主題曲|插曲|片尾曲|片頭曲|片头曲|主题歌|主題歌|${songRole}`,'u');
// Whether a description's quoting follows the rule above (`roles`: each
// quoted work needs its own role after it, before the next quote and within
// its own clause, so a work never borrows a role across a separator:
// `《乙》|电影主题曲` is not a description).
function wellQuoted(value,roles) {
 if(quoteMark.test(withoutWorks(value)))return false;
 return !roles||descriptionClauses(value).every(clause=>{
  const quotes=[...clause.matchAll(workQuote)];
  return quotes.every((quote,index)=>roleWord.test(clause.slice(quote.index+quote[0].length,quotes[index+1]?.index??clause.length)));
 });
}
// Besides the listed wording: any language or dialect (语, 话) or a named
// foreign script (泰文…), an instrument, voice, performance, speed, key,
// dance, mix, sound character or recording (录, 錄: 重录, 灌錄; a
// documentary, 纪录片 or 纪录电影, is a medium and is set aside first).
const materialHan=new RegExp(`${renditionWording}|[语語话話琴笛箫簫鼓弦筝箏胡唱奏声聲速调調舞混剪音录錄]|(?:泰|法|德|俄|越南|藏|蒙|西班牙|葡萄牙|意大利|印尼|马来|馬來|阿拉伯)文`,'u');
const themeRoleWording=/主题曲|主題曲|插曲|片尾曲|片頭曲|片头曲|主题歌|主題歌/u;
// An edition word written with a dash or other punctuation between its parts
// reads as the spaced or joined word (`TV-Size`, `TV–Size`, `Re–Recording`,
// `Lo–Fi`, `Re-Mix`).
const latinEditionIn=text=>[text,text.replace(/[^\p{L}\p{N}\s]+/gu,' '),text.replace(/[^\p{L}\p{N}\s]+/gu,'')]
 .some(value=>latinEdition.test(value));
// A medium whose name holds a rendition character is a medium, not a
// rendition: a documentary (纪录片, 纪录电影: 录), a stage, radio or audio
// drama (话剧, 音乐剧, 舞台剧, 舞剧, 童话剧, 有声剧, 声优剧) and a theatrical
// edition (剧场版, 劇場版: 版). Only the medium's own name is set aside: any
// rendition after it is still read (`音乐剧风格`, `音乐剧版`, `音乐剧选段`,
// `剧场版 钢琴版`).
const documentary=/[纪紀记記][录錄](?:片|[电電]影)|(?:话|話|音乐|音樂|舞台|童话|童話|有声|有聲|声优|聲優|舞)[剧劇]|[剧劇][场場]版/gu;
// A style or manner (式, 风, 風, 腔, 味, 范, 範, 感) after a medium, Han or
// Latin, names a rendition (`电影感`, `《甲》电视剧风主题曲`, `《甲》影集风片尾曲`,
// `音乐剧式`, `音乐剧 风`, `音乐剧·风`, `From "Alpha" TV Special 风`). The media
// are those the parser names elsewhere: the Han media and their series words
// (影集, 连续剧), opera and radio drama (歌剧, 广播剧, as the Latin `Opera` and
// `Radio Drama`), each also as its own edition (`电影版风`), the documentary,
// stage and theatrical media, and the Latin media with their compound forms
// (`TV Special`, `Radio Drama`, `Short Film`).
// The style follows its medium directly or after spacing or punctuation within
// the same clause (not across `|`, `/`, `、` and the other clause separators),
// and ends a word. The text written against the style character is read as
// a whole: it is the description's own wording when it is empty (spacing,
// punctuation or a quoted work comes next), or when some reading of it splits
// it into description words, any number in any order, up to a role
// (`感主题曲`, `风宣传曲`, `式片头主题曲`, `风片头中文主题曲`, `感片头第1话主题曲`,
// `风插曲之一`, `风原声音乐剧主题曲`: 原声 and 音乐剧, `风故事第 1 话主题曲`) or to
// the next spacing, punctuation or quoted work (`风OST`, `风原声`, `风2`,
// `式电影`). The words are a
// role position (片头, 片尾, 片中), 中文, soundtrack wording (原声, 原声带,
// 原声音乐专辑, 原声大碟, and 专辑 or 大碟 on their own: `OST专辑`), an
// episode or season (`第1话`, `第二季`), a medium or its edition (`电影`,
// `影集版`, `剧场版`), 影视 or 电视 (film and television, television:
// `风影视主题曲`, `风影视原声带主题曲`, `风电视原声带主题曲`), Latin letters or
// digits, and a possessive particle (的,
// 之, の); before a role, the role qualifiers too, with 同名, 原创 and 官方
// (`风故事主题曲`, `风同名主题曲`). A particle never comes directly before a
// qualifier: `风的故事主题曲` and `风之青春主题曲` read as work names, while
// `风的主题曲` and `风的故事曲` (a role) do not. Any other text makes the style
// character the start of a longer word, the name of a work, so it is not a
// style (`From the TV Series 风起陇西`, `动画 风之谷 主题曲`, `电视剧 风的季节 主题曲`,
// `电影风中奇缘主题曲`, `感动插曲`, and the two-character words `风味` and `感觉`):
// those stay descriptions, as on 72b57db.
// In a `from` phrase without a quoted work in its clause, the Latin words after
// `from` and up to its last medium word name the medium (words hyphenated
// with a hyphen, U+002D or U+2010 to U+2012, `Made‑for‑TV`, though not
// another dash, `Anime—the Film`, nor a hyphen that ends a word, `Alpha-
// Film`), and
// the text after them is the work's name, not the medium's style (`From the
// Film 风`, `From the Documentary Film 风`,
// `From the Made-for-TV Movie 風`); after a `from` phrase, a later clause led
// by `the` and a medium is read the same way (`From the Series 风 & the Film
// 风`), but not without one (`《甲》主题曲 | the Film 风` keeps the bracket).
// With a quoted work in the clause (`From the Film – 风 "Alpha"`, `From
// "Alpha" Film 风`) the style is read as usual.
// It is read before any medium is set aside. A quoted work is masked first, so
// neither its own name (`音乐剧《风之谷》`) nor the wording after it
// (`纪录片《甲》风光主题曲`) is read as the medium's style.
const latinMedium='(?<![\\p{Script=Latin}\\p{N}])(?:(?:tv|television|radio)\\s+(?:specials?|movies?|films?|series|shows?|dramas?|plays?)|short\\s+films?|motion\\s+pictures?|films?|movies?|series|dramas?|musicals?|shows?|anime|games?|tv|television|documentar(?:y|ies)|operas?|plays?)';
// (The clause separators are `clauseSeparator`'s, below.)
const styleJoiner='(?:(?![|｜/／、;；,，&＆])[\\s\\p{P}\\p{S}])*';
const episode=/第\s*[0-9０-９一二三四五六七八九十百]+\s*[话話集期]/gu;
const soundtrackWord=/原[声聲](?:音[乐樂])?/gu;
// A theme role's own language and edition (see `materialOutsideWork`).
const themeExemption=/中文|(?:电视剧|電視劇|电影|電影|影视剧|影視劇|网剧|網劇|剧集|劇集|影集|动画|動畫)版/gu;
const hanMedium=`(?:${medium}|连续剧|連續劇|影集|歌剧|歌劇|广播剧|廣播劇)版?|${documentary.source}`;
const rolePosition='(?:片头|片頭|片尾|片中)';
// A description word that may follow a style (see above), read whole: a role
// (1), a role qualifier (2), a possessive particle (3), or one of the others.
// An episode and a Latin or digit run are read separately.
const soundtrackNoun='原[声聲](?:音[乐樂])?(?:[带帶碟集]|大碟|[专專][辑輯])?|[专專][辑輯]|大碟';
// 影视 and 电视 are description words here only, not media a style may
// follow.
const styleWord=new RegExp(`^(?:(${roleWord.source})|(${roleQualifier}|同名|原[创創]|官方)|([的之の])|${rolePosition}|中文|${soundtrackNoun}|${hanMedium}|影[视視]|[电電][视視])$`,'u');
// The longest Han description word (电视连续剧版, 原声音乐专辑).
const longestStyleWord=6;
const styleEpisode=/第\s*[0-9０-９一二三四五六七八九十百]+\s*[话話集期季部]/uy;
const styleLatin=/[\p{Script=Latin}\p{N}]+/uy;
// Read at its position by code point, so a symbol outside the Basic
// Multilingual Plane (an emoji) is a break too.
const styleBreak=/[\s\p{P}\p{S}\u0001]/uy;
// Whether the text written against a style character at `index` is the
// description's own wording: some reading of it into description words, at
// most four states per position, reaches a role, or reaches spacing,
// punctuation, a quoted work or the end without a qualifier; a particle is
// never directly before a qualifier. The reading stops at the first text that
// is no description word; a style character after a medium is none, so each
// style's reading ends before the next style starts.
function endsStyle(value,index) {
 const seen=new Set(),open=[[index,false,false]];
 while(open.length) {
  const [at,qualified,particle]=open.pop(),state=`${at} ${qualified} ${particle}`;
  if(seen.has(state))continue;
  seen.add(state);
  styleBreak.lastIndex=at;
  if(at>=value.length||styleBreak.test(value)) {
   if(!qualified)return true;
   continue;
  }
  for(let length=1;length<=longestStyleWord&&at+length<=value.length;length++) {
   const word=styleWord.exec(value.slice(at,at+length));
   if(!word)continue;
   if(word[1])return true;
   if(word[2]) {
    if(!particle)open.push([at+length,true,false]);
   } else open.push([at+length,qualified,Boolean(word[3])]);
  }
  for(const run of [styleEpisode,styleLatin]) {
   run.lastIndex=at;
   if(run.test(value))open.push([run.lastIndex,qualified,false]);
  }
 }
 return false;
}
const mediumStyle=new RegExp(`(?:${hanMedium}|${latinMedium})${styleJoiner}[式风風腔味范範感]`,'giu');
// A `from` phrase's Latin words up to its last medium word (`From the
// Made-for-TV Movie`), at the start or after a clause separator, or a later
// clause's `the` and medium after a `from` phrase (`… & the Film`), when no
// quoted work follows in its clause. The separator stays, so a medium before
// it still ends its clause. `and` is found at its own position, so a long
// spacing run is read once, and the lead's words never cross it (`From the
// Film Alpha and Film 风` reads its second clause, as with `&`).
const leadSeparator='[|｜/／、;；,，&＆]|(?<=\\s)and\\s';
const latinWord='[\\p{Script=Latin}\\p{N}]+(?:[\'’\\-\\u2010-\\u2012][\\p{Script=Latin}\\p{N}]+)*[\'’]?';
const fromOpening='(?:(?:love\\s+)?theme\\s+(?:song\\s+)?)?from\\s';
const latinWorkLead=new RegExp(`(^|${leadSeparator})(\\s*(?:${fromOpening}|the\\s))\\s*(?:(?!and\\s)${latinWord}\\s+)*${latinMedium}(?![\\p{Script=Latin}\\p{N}])`,'giu');
const fromBefore=new RegExp(`(?:^|${leadSeparator})\\s*${fromOpening}`,'iu');
const clauseBreak=new RegExp(leadSeparator,'giu');
const fromOpens=new RegExp(`^\\s*${fromOpening}`,'iu');
function setWorkLeadsAside(text) {
 // Where the first `from` phrase opens, found once, so many `the` clauses
 // without one are read once.
 const firstFrom=text.search(fromBefore);
 return text.replace(latinWorkLead,(lead,separator,opening,offset)=>{
  if(!fromOpens.test(opening)&&!(firstFrom>=0&&firstFrom<offset))return lead;
  clauseBreak.lastIndex=offset+lead.length;
  const next=clauseBreak.exec(text);
  return text.slice(offset+lead.length,next?next.index:text.length).includes('\u0001')?lead:`${separator} `;
 });
}
const styledMedium=value=>{
 const text=setWorkLeadsAside(value.replace(workQuote,'\u0001'));
 return [...text.matchAll(mediumStyle)].some(style=>endsStyle(text,style.index+style[0].length));
};
const materialOutsideWork=value=>{
 if(styledMedium(value))return true;
 let rest=withoutWorks(value).replace(documentary,' ');
 if(themeRoleWording.test(rest))rest=rest.replace(episode,' ').replace(soundtrackWord,' ').replace(themeExemption,' ');
 return materialHan.test(rest)||latinEditionIn(rest);
};
// A Latin description may not name an edition, rendition or language outside
// its quoted works either, in Latin or Han wording (`From "Alpha" - TV Size`,
// `From "Alpha" - TV-Size`, `From the Series Alpha (English Version)`, `From
// "Alpha" 重新灌錄主題曲`, `From "Alpha" - 粤语版`); its lead (`Theme from`),
// soundtrack wording (`OST`, `Soundtrack`, `Score`, 原声), an episode (`第2话`),
// a medium that shares an edition word (`Radio Drama`, `TV Special`, `Short
// Film`) and the media above (纪录片, 音乐剧, 剧场版) are not one.
const latinLead=/^(?:(?:love\s+)?theme\s+(?:song\s+)?)?from\s+/iu;
const latinSoundtrackWording=/(?<![\p{Script=Latin}\p{N}])(?:theme|ost|soundtrack|score|bgm|radio\s+(?:drama|play|series|show)s?|(?:tv|television)\s+specials?|short\s+films?)(?![\p{Script=Latin}\p{N}])/giu;
const latinMaterial=value=>{
 if(styledMedium(value))return true;
 const rest=withoutWorks(value).replace(latinLead,' ').replace(latinSoundtrackWording,' ').replace(documentary,' ').replace(episode,' ').replace(soundtrackWord,' ');
 return latinEditionIn(rest)||materialHan.test(rest);
};
const isTitleDescription=value=>douyinDescription.test(value)
 ||latinDescription.test(value)&&wellQuoted(value,false)&&!latinMaterial(value)
 ||roleDescription.test(value)&&wellQuoted(value,true)&&!materialOutsideWork(value);
// A dash theme description names one work with its medium on either side,
// `- 電視劇《X》片尾曲` or Spotify's `- 《X》電視劇片尾曲`, and an explicit theme
// role, under the same quote grammar as a bracket description (no other quote
// mark, none inside the work's name). Other dash subtitles stay part of the
// title.
const themeRole='(?:(?:片[头頭尾])?主[題题][曲歌]|片[头頭尾]曲|插曲)';
// The dash is found at its own position (after spacing), so a long spacing
// run is read once.
const themeDescriptionSuffix=new RegExp(`(?<=\\s)[-–—]\\s+(?:${medium}${pairedWork}|${pairedWork}\\s*${medium})${themeRole}\\s*$`,'u');
const japaneseThemeDescription=/\s*\(([^()\r\n]*[\p{Script=Hiragana}\p{Script=Katakana}][^()\r\n]*)\)$/u;
const guestCredit=/\s*\((?:feat\.?|ft\.?|featuring|with)\s+([^()]+)\)/gi;
const liveLabel=/\(\s*live\s*版?\s*\)/gi;
// The same Douyin label after a spaced dash, closing the title (Spotify
// `可不可以 - 抖音热歌`). Nothing may follow it: `- 抖音热歌 Remix` and
// `- 抖音热歌 (Live)` stay part of the title. `72b57db` did not read it, so
// NetEase's routing (`production`) still does not.
const douyinDashDescription=/(?<=\s)[-–—]\s+(抖音[热熱]歌)\s*$/u;
// As with a bracketed label, none in a title with an unbalanced bracket, and
// never the whole title.
function douyinDashParts(raw) {
 const dash=raw.match(douyinDashDescription),title=dash?raw.slice(0,dash.index).trim():'';
 return dash&&title&&!/[()[\]]/u.test(raw.replace(titleAnnotation,''))?{title,label:dash[1]}:null;
}
function annotationParts(raw,production=false) {
 const dash=production?null:douyinDashParts(raw),descriptions=dash?[dash.label]:[],title=dash?.title??raw;
 const malformedAnnotations=/[()[\]]/u.test(title.replace(titleAnnotation,''));
 const described=production?value=>productionTitleDescription.test(value):isTitleDescription;
 const base=malformedAnnotations?title:title.replace(titleAnnotation,annotation=>{
  if(!described(annotation.trim().slice(1,-1))||sensitiveCredit.test(annotation))return annotation;
  descriptions.push(annotation.trim());return '';
 });
 return {base:base.trim(),descriptions,malformedAnnotations};
}
export const stripTitleDescription=value=>annotationParts(value.normalize('NFKC')).base;
// A title without a closing dash Douyin label; any other title as given.
export const stripDouyinDashDescription=value=>douyinDashParts(value.normalize('NFKC'))?.title??value;
function themeSuffixParts(value) {
 const match=value.match(themeDescriptionSuffix);
 if(!match||sensitiveCredit.test(match[0])||!wellQuoted(match[0].replace(/^\s*[-–—]\s*/u,''),true))return {title:value.trim(),description:null};
 return {title:value.slice(0,match.index).trim(),description:match[0].replace(/^\s*[-–—]\s*/u,'').trim()};
}
export const stripThemeDescriptionSuffix=value=>themeSuffixParts(value.normalize('NFKC')).title;
function normalizeJapaneseThemeTitle(value) {
 const title=value.normalize('NFKC'),match=title.match(japaneseThemeDescription);
 return match&&!sensitiveCredit.test(match[1])&&match[1].endsWith('全話OP')
  ?title.slice(0,match.index)+` (${match[1].slice(0,-4)})`:title;
}
export function japaneseThemeSearchTitle(value) {
 const title=value.normalize('NFKC'),match=title.match(japaneseThemeDescription);
 return match&&!sensitiveCredit.test(match[1])?title.slice(0,match.index).trim():null;
}
// `themeSuffix` is the Spotify title policy: a dash theme description.
// `production` reads descriptions exactly as `72b57db` did: the theme roles
// with no quoting or rendition rule, not the listed song roles (`故事曲`).
// NetEase's routing (its title-only query and profile-read order) uses it.
export function parseRecordingTitle(raw='',{themeSuffix=false,production=false}={}) {
 const normalized=raw.normalize('NFKC'),theme=themeSuffix?themeSuffixParts(normalized):{title:normalized,description:null};
 const {base,descriptions,malformedAnnotations}=annotationParts(theme.title,production),guests=[],rules=[];
 if(normalized!==raw)rules.push('unicode_compatibility');
 if(theme.description)rules.push('theme_description_suffix');
 if(descriptions.length)rules.push('soundtrack_description');
 const searchTitle=base.replace(guestCredit,(annotation,credit)=>{guests.push(credit);return '';}).trim();
 if(guests.length)rules.push('guest_credit');
 const live=searchTitle.replace(liveLabel,'(Live)'),title=normalizeJapaneseThemeTitle(live).trim();
 if(live!==searchTitle)rules.push('live_label');
 if(title!==live)rules.push('japanese_theme_description');
 // A dash theme description is a description too: its work names the release.
 return {raw,normalized,title,searchTitle,guests,
  descriptions:[...(theme.description?[theme.description]:[]),...descriptions],rules,malformedAnnotations};
}
// `72b57db`'s dash theme description, read exactly as it did: one of four
// media before a 《》 or 「」 work and a theme role.
const productionThemeSuffix=/(?<=\s)[-–—]\s+(?:電視劇|电视剧|電影|电影|動畫|动画)[「《][^「」《》\n]+[」》](?:主題曲|主题曲|片尾曲|片頭曲|片头曲|插曲|主題歌|主题歌)\s*$/u;
// The title keys the name gates compare: the parsed title with and without
// the dash description, and the title with every description set aside
// (catalog equivalence). `production` reads them as `72b57db` did.
const titleKeys=(value,production)=>{
 const normalized=(value??'').normalize('NFKC');
 const suffixless=production
  ?normalized.replace(productionThemeSuffix,description=>sensitiveCredit.test(description)?description:'').trim()
  :themeSuffixParts(normalized).title;
 return [parseRecordingTitle(suffixless,{production}).title,parseRecordingTitle(normalized,{production}).title,
  annotationParts(suffixless,production).base].map(key=>normalizeRecordingText(key));
};
const sameTitleKeys=(a,b,production)=>{const x=titleKeys(a,production),y=titleKeys(b,production);return x.some((key,i)=>key&&key===y[i]);};
// A title this change reads differently from `72b57db`.
const newlyRead=value=>JSON.stringify(titleKeys(value,false))!==JSON.stringify(titleKeys(value,true));
// Two titles `72b57db` could not match but this change may: one of them is
// read differently here, and under `72b57db`'s reading their keys differ.
// That covers every equivalence that sets the newly read description aside
// (the bare title, a long-title typo), not only equal keys: `因为爱情` for
// `因為愛情 (《甲》电视剧故事曲)`. For a catalog request NetEase also compares
// the titles without a credited solo artist's prefix (`Eason Chan - 因为爱情`),
// as `72b57db`'s catalog equivalence did. Rows admitted that way are ranked
// only after `72b57db`'s own rows have had their say (NetEase).
export function newlyMatchedTitles(a,b) {
 return typeof a==='string'&&typeof b==='string'&&(newlyRead(a)||newlyRead(b))&&!sameTitleKeys(a,b,true);
}
export function normalizeRecordingText(value = '') {
 return simplifyRecordingScript(value).toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
}
// The works a parsed title's descriptions name, `《步步驚心》`, each in one of
// the paired delimiters a description may quote a work with.
export const descriptionWorks=parsed=>new Set(parsed.descriptions
 .flatMap(description=>[...description.matchAll(workQuote)].map(match=>normalizeRecordingText(quotedName(match))))
 .filter(Boolean));
// A film and a series are different releases, in Han or Latin wording
// (`电影`, `Original Motion Picture Soundtrack`; `电视剧`, `电视连续剧`,
// `Original Television Soundtrack`, `Original Drama Soundtrack`). 影视剧 and
// 动画 name neither, and neither does a label that names both
// (`电影电视剧主题曲`). 影集 (a series, `《甲》影集版片尾曲`) names a series too.
// Reads normalized text.
// A theatrical edition (剧场版, an anime's film) is a film, and so is a
// television film (`TV Movie`, `Television Film`), as 电视电影 is.
const namedMedia=value=>({film:/电影|motionpicture|film|movie|[剧劇][场場]版/u.test(value),
 series:/电视剧|连续剧|网剧|网络剧|剧集|(?<!电)影集|television(?!movie|film)|series|drama/u.test(value)});
export const mediumKind=value=>{
 const {film,series}=namedMedia(value);
 return film===series?null:film?'film':'series';
};
// In a description, a Latin `TV` is television (`From the TV Special "Alpha"`,
// as `Television Special`); it counts only as a whole word (not `KTV`, `MTV`).
const latinTV=/(?<![\p{Script=Latin}\p{N}])tv(?![\p{Script=Latin}\p{N}])/giu;
const descriptionMediaText=value=>normalizeRecordingText(withoutWorks(value).replace(latinTV,' television '));
const textMedium=value=>mediumKind(descriptionMediaText(value));
const namesBothMedia=value=>{const {film,series}=namedMedia(descriptionMediaText(value));return film&&series;};
// The medium each quoted work is described with (`works`), the media named
// by role descriptions without a work (`workless`), and the works whose own
// part names both media at once (`both`: `《甲》电影及电视剧主题曲`; for the
// soundtrack-single rule only, since a label naming both conflicts with
// neither medium).
//
// A description is first split into clauses at its separators (`|`, `/`, `、`,
// `;`, `,`, `&`, `and`), never inside a quoted work's name (`From "Pride and
// Prejudice"`). Within a clause, a work's own part starts after the last role
// before it and ends with its own role (`电影《甲》主题曲 电视剧《乙》插曲`: 甲 a
// film, 乙 a series); a Latin work has no role, so its part ends with the next
// work or the clause. Wording after the clause's last role is the last work's
// (`《甲》主题曲 - 电影`: 甲 a film) unless it names a role of its own, which
// makes it a description without a work.
//
// A clause with a role and no work is a description without a work
// (`电影主题曲|电视剧《乙》插曲`: 乙 a series; `《甲》电影故事曲|电视剧插曲`: 甲 a
// film). A clause with neither belongs to the clause before it: to the last
// work (`《甲》主题曲|电影`, `"Alpha" the Film and "Beta"`: 甲 and Alpha
// films), or, after a clause without a work, to no work
// (`主题曲 - 电影|《乙》插曲`: 乙 has no medium). Clauses before the first work
// lead that work (`电影|《甲》主题曲`), unless a role comes before the work in
// its own clause: they then lead that role, a description without a work
// (`电影|主题曲 《甲》插曲`: 甲 has no medium).
const roleWords=new RegExp(roleWord.source,'gu');
// `and` is found at its own position (spacing before it stays with the clause
// before), so a long spacing run is read once.
const clauseSeparator=/[|｜/／、;；,，&＆]|(?<=\s)and\s+/iu;
const clauseSeparators=new RegExp(clauseSeparator.source,'giu');
const descriptionClauses=description=>{
 const masked=description.replace(workQuote,quote=>'\u0001'.repeat(quote.length)),clauses=[];let start=0;
 for(const separator of masked.matchAll(clauseSeparators)){clauses.push(description.slice(start,separator.index));start=separator.index+separator[0].length;}
 clauses.push(description.slice(start));
 return clauses;
};
export function describedMedia(parsed) {
 const works=new Map(),workless=new Set(),both=new Set();
 const outside=text=>{const kind=textMedium(text);if(kind)workless.add(kind);};
 const describe=(work,text)=>{
  if(!work)return;if(!works.has(work))works.set(work,new Set());
  const kind=textMedium(text);if(kind)works.get(work).add(kind);else if(namesBothMedia(text))both.add(work);
 };
 for(const description of parsed.descriptions) {
  if(![...description.matchAll(workQuote)].length){outside(description);continue;}
  // `owner`: the work a clause without a role belongs to; null after a clause
  // without a work; undefined before the first work.
  let owner,leading=[];
  for(const clause of descriptionClauses(description)) {
   const quotes=[...clause.matchAll(workQuote)];
   if(!quotes.length) {
    if(roleWord.test(clause)){outside([...leading,clause].join(' '));leading=[];owner=null;}
    else if(owner)describe(owner,clause);
    else if(owner===null)outside(clause);
    else leading.push(clause);
    continue;
   }
   let start=0;
   quotes.forEach((quote,index)=>{
    const roles=[...clause.slice(start,quote.index).matchAll(roleWords)].at(-1);
    // A role before the work names no work; it takes the clauses leading it.
    if(roles){const lead=start+roles.index+roles[0].length;outside([...leading,clause.slice(start,lead)].join(' '));leading=[];start=lead;}
    const after=quote.index+quote[0].length,next=quotes[index+1]?.index??clause.length;
    const role=roleWord.exec(clause.slice(after,next));
    const end=role?after+role.index+role[0].length:index===quotes.length-1?clause.length:after;
    owner=normalizeRecordingText(quotedName(quote));
    describe(owner,[...leading,clause.slice(start,end)].join(' '));leading=[];start=end;
   });
   const rest=clause.slice(start);
   if(roleWord.test(rest)){outside(rest);owner=null;}
   else describe(owner,rest);
  }
  for(const clause of leading)outside(clause);
 }
 return {works,workless,both};
}
// Descriptions are informational, but when both titles name works and share
// none, when a work they share is described in different media on each side
// (`《甲》电影故事曲` and `《甲》电视剧故事曲`), or when neither names a work
// and each names one medium and they differ (`电影主题曲` and `电视剧主题曲`),
// they are two songs. A medium given to one work is compared only with that
// same work: `《甲》电影主题曲` and `《甲》主题曲|《乙》电视剧插曲` do not conflict.
export const conflictingWorks=(left,right)=>{
 const a=descriptionWorks(left),b=descriptionWorks(right);
 if(a.size>0&&b.size>0&&![...a].some(work=>b.has(work)))return true;
 const p=describedMedia(left),q=describedMedia(right);
 for(const [work,kinds] of p.works) {
  const other=q.works.get(work);
  if(kinds.size&&other?.size&&![...kinds].some(kind=>other.has(kind)))return true;
 }
 return !a.size&&!b.size&&p.workless.size===1&&q.workless.size===1&&[...p.workless][0]!==[...q.workless][0];
};
// A title with its soundtrack descriptions (bracket and dash) set aside.
export const describedTitleBase=value=>stripTitleDescription(stripThemeDescriptionSuffix(value));
// A display annotation that names the same performance's release edition,
// from a closed grammar judged on its own text before normalization: `Live`,
// `Live Version`, `Live版`, `现场版`, `Radio Edit`, `Single Version`, `2011
// Remaster`, `Mono`. Any other wording (`Theme`, `OST`, `Bonus`, `出版风云`) is
// not one.
const headerEdition=/^(?:live(?:\s*(?:version|ver\.?|edition|版))?|现场版?|現場版?|(?:radio|single|album)\s+(?:edit|version)|(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?(?:\s+version)?|(?:mono|stereo)(?:\s+version)?)$/iu;
export const editionAnnotation=value=>typeof value==='string'&&headerEdition.test(value.normalize('NFKC').trim().replace(/\s+/gu,' '));
// A display title that adds only edition annotations to the primary name:
// `一路生花 (Live)` to `一路生花`, `Song - Radio Edit` to `Song`.
export function displayAddsOnlyEdition(primary,display) {
 if(typeof primary!=='string'||typeof display!=='string')return false;
 const p=primary.normalize('NFKC').trim(),d=display.normalize('NFKC').trim();
 if(!p||d===p||!d.startsWith(p))return false;
 const labels=[];
 const rest=d.slice(p.length)
  .replace(/\s*[(（\[【]([^()（）\[\]【】]+)[)）\]】]/gu,(match,label)=>{labels.push(label);return ' ';})
  .replace(/^\s*[-–—]\s*(.+)$/u,(match,label)=>{labels.push(label);return ' ';});
 return !rest.trim()&&labels.length>0&&labels.every(editionAnnotation);
}
// A title with its trailing edition annotations set aside, bracket or dash:
// `一剪梅 (重制版)` and `一剪梅 - 重制版` to `一剪梅`, `Song - 2011 Remaster`
// to `Song`. The annotations are editionAnnotation's closed grammar plus a
// Chinese remaster (`重制版`, `重製版`); any other annotation (`钢琴版`,
// `伴奏`, a soundtrack description) ends the scan. Null when nothing is set
// aside. Sheet headings name such a release by the work's plain title.
const chineseRemaster=/^(?:重制|重製)版?$/u;
export function editionlessTitle(title) {
 if(typeof title!=='string')return null;
 let text=title.normalize('NFKC').trim(),changed=false;
 for(;;) {
  // NFKC has already folded （） into (); each bracket closes its own kind.
  const match=text.match(/^(.*?)\s*(?:\(([^()[\]【】]+)\)|\[([^()[\]【】]+)\]|【([^()[\]【】]+)】|\s[-–—]\s*([^-–—]+))$/u);
  const label=match?(match[2]??match[3]??match[4]??match[5]).trim().replace(/\s+/gu,' '):'';
  if(!match||!match[1].trim()||!(editionAnnotation(label)||chineseRemaster.test(label)))break;
  text=match[1].trim();changed=true;
 }
 return changed?text:null;
}
// Latin edition wording anywhere in a text.
export const namesLatinEdition=value=>typeof value==='string'&&latinEdition.test(value.normalize('NFKC'));

// A sheet heading names the song's title when it is the same title, or the
// same title once each side's recognized soundtrack descriptions (bracket or
// dash) are set aside and the two do not name different works:
// `石楠小札 (《玉簟秋》电视剧燃心守护曲)` heads 石楠小札. A rendition, any other
// bracket or another work still has to match.
export function sameHeadingTitle(value,title,key=normalizeRecordingText) {
 if(typeof value!=='string'||typeof title!=='string')return false;
 if(key(value)===key(title))return true;
 const base=key(describedTitleBase(title));
 if(!base||key(describedTitleBase(value))!==base)return false;
 return !conflictingWorks(parseRecordingTitle(value,{themeSuffix:true}),parseRecordingTitle(title,{themeSuffix:true}));
}
// A heading line that quotes a work, anywhere in it, when the title's
// descriptions name works and that one is not among them: another song's
// heading, never set aside as this song's.
export function namesOtherWork(text,title) {
 if(typeof text!=='string'||typeof title!=='string')return false;
 const own=descriptionWorks(parseRecordingTitle(title,{themeSuffix:true}));
 const quoted=[...text.normalize('NFKC').matchAll(workQuote)].map(match=>normalizeRecordingText(quotedName(match))).filter(Boolean);
 return own.size>0&&quoted.some(work=>!own.has(work));
}
