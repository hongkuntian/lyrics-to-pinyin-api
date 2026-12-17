import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecordingTitle,stripThemeDescriptionSuffix,describedMedia,mediumKind} from '../../api/utils/recording-title.js';
import {sameIdentityAlbum,sameReleaseName,sameReleaseLabel,qqSoundtrackOfSingle,bareSoundtrackMatch,sameSpotifyTitle,recordingScore} from '../../api/utils/recording-match.js';

// Song and album labels below are the user's reported Spotify catalog values
// and their QQ counterparts; the rules are general.
// Song 2 (`Beautiful Myth (美麗的神話)`) is bound to QQ 97162 by review
// (spotify-reviewed-sources.json, tested in qq-provider), not by a title rule.
test('a bilingual `Latin (Han)` Spotify title is its own title; no source matches it through the bracket',()=>{
 for(const raw of ['Beautiful Myth (美麗的神話)','Myth (神話)','Hello World (你好 世界)']) {
  const parsed=parseRecordingTitle(raw,{themeSuffix:true});
  assert.equal(parsed.title,raw,raw);assert.deepEqual(parsed.descriptions,[],raw);
 }
 for(const source of ['美丽的神话','美麗的神話','美丽的神话 (《神话》电影主题曲)','Endless Love (美麗的神話)','Beautiful Myth'])
  assert.equal(sameSpotifyTitle(source,'Beautiful Myth (美麗的神話)'),false,source);
 // Sol's round-4 and round-5 probes: the ordinary 美丽的神话 is admitted for no
 // bilingual title without review, whatever its outer words.
 const ordinary={source:'qq',id:'97162',title:'美丽的神话',artist:'孙楠 & 韩红',album:'忘不了你',duration:292,creditedArtistNames:['孙楠','韩红'],creditedArtistIDs:['138','4419']};
 const request={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',artist:'孫楠',album:'Myth (神話)',duration:292,creditedArtistNames:['孫楠'],creditedArtistsComplete:false};
 for(const title of ['Beautiful Myth (美麗的神話)','Beautiful Myth Uncut (美麗的神話)','Myth Uncut (神話)','Beautiful Myth Take Two (美麗的神話)'])
  assert.equal(recordingScore(ordinary,{...request,title}),-1,title);
});
test('a soundtrack description may name one work and a listed song role',()=>{
 // The reported songs and roles from the user's Spotify library.
 for(const raw of ['石楠小札 (《玉簟秋》电视剧燃心守护曲)','借影 (《嫁金钗》电视剧恸情曲)','歪门的哲理 (《早春晴朗》电视剧故事曲)','大鱼 (唱片版) (《大鱼海棠》动画电影印象曲)','X (《Y》推广曲)','X (电影《Y》宣传曲)','X (《Y》角色歌)',
  '像晴天像雨天 (电视剧《难哄》心动曲)','若你的世界没有暖阳 (《入青云》影视剧宿命救赎曲)','未烬之火 (《这一秒过火》影视剧守望情深曲)','小美滿 (電影《熱辣滾燙》熱辣陪伴曲)']) {
  const parsed=parseRecordingTitle(raw,{themeSuffix:true});assert.equal(parsed.descriptions.length,1,raw);assert.ok(!parsed.title.includes('《'),raw);
 }
 // Instrumental, arrangement, voice, language, speed and re-recording wording,
 // a role outside the list, no role, or unpaired brackets.
 for(const raw of ['X (《Y》钢琴曲)','X (《Y》电视剧纯音乐)','X (《Y》)','X (《Y》演奏曲)','X (《Y》电视剧主题曲伴奏)','X (《Y》Live)','X (《Y》合唱曲)','X (《Y》配乐曲)',
  'X (《作品》电视剧独唱曲)','X (《Y》加速曲)','X (《Y》重录曲)','X (《Y》古筝曲)','X (《Y》二胡曲)','X (《Y》吉他曲)','X (《Y》小提琴曲)','X (《Y》八音盒曲)','X (《Y》交响曲)',
  'X (《Y》管弦乐曲)','X (《Y》背景曲)','X (《Y》无人声曲)','X (《Y》清唱曲)','X (《Y》伴唱曲)','X (《Y》舞曲)','X (《Y》串烧曲)','X (《Y》混剪曲)','X (《Y》说唱曲)',
  'X (《Y》摇滚曲)','X (《Y》粤语歌)','X (《Y》英文歌)','X (《Y》男声曲)','X (《Y》女声歌)','X (《Y》童声曲)','X (《Y》对唱曲)','X (《Y》序曲)','X (《Y》曲)','X (《Y》歌)',
  'X (《Y》燃心独唱守护曲)','X (《Y》粤语守护曲)','X (《Y」守护曲)','X (「Y》故事曲)',
  // A qualifier outside the closed list: arrangement, recording or any other
  // wording (Sol's round-7 probes), a character's name.
  'Synthetic (《甲》电视剧重編故事曲)','Synthetic (《甲》电视剧另錄故事曲)','Synthetic (《甲》电视剧重编故事曲)','X (《Y》文旅推广曲)','X (《Y》栾念人物曲)','X (《Y》新版故事曲)',
  // Qualifier wording that names a language, dialect, instrument, dance or speed.
  'X (《Y》电视剧泰语故事曲)','X (《Y》变速故事曲)','X (《Y》四川话故事曲)','X (《Y》竖琴守护曲)','X (《Y》手风琴故事曲)','X (《Y》伴舞故事曲)','X (《Y》泰文推广曲)','X (《Y》主题曲 DJ版)',
  // A theme role with rendition, language or voice wording outside the work.
  'X (《Y》粤语主题曲)','X (《Y》主题曲 钢琴版)','X (《Y》主题曲粤语版)','X (电视剧《Y》片尾曲 女声版)','X (《Y》主题曲 Piano Ver.)','X (《Y》英文插曲)'])
  assert.deepEqual(parseRecordingTitle(raw,{themeSuffix:true}).descriptions,[],raw);
 // Wording inside the work's own name, `中文` alone and an episode are not renditions.
 for(const raw of ['不將就 (電影《何以笙簫默》主題曲)','孤勇者 (《英雄聯盟：雙城之戰》動畫劇集中文主題曲)','X (《【我推的孩子】》TV动画片头曲|第1话片尾曲)','X (《钢琴家》电视剧故事曲)','X (《Y》欢乐成长曲)','X (电影《Y》原声主题曲)','光亮（大型紀錄片《紫禁城》主題歌）'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).descriptions.length,1,raw);
 // The source side is parsed the same way: QQ's Cantonese or no-vocals row
 // keeps its label and conflicts with the Mandarin theme request.
 const request={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',title:'X (《Y》电视剧主题曲)',artist:'Singer',album:'Album',duration:200,creditedArtistNames:['Singer'],creditedArtistsComplete:true};
 const song={source:'qq',id:'1',title:'X',artist:'Singer',album:'Album',duration:200,creditedArtistNames:['Singer'],creditedArtistIDs:['1']};
 assert.ok(recordingScore(song,request)>=0);
 for(const title of ['X (《Y》粤语歌)','X (《Y》无人声曲)','X (《Y》古筝曲)','X (《Y》泰语故事曲)','X (《Y》粤语主题曲)','X (《Y》主题曲 钢琴版)'])assert.equal(recordingScore({...song,title},request),-1,title);
 // And the request side: a Cantonese or piano theme request refuses the plain row.
 for(const title of ['X (《Y》电视剧粤语主题曲)','X (《Y》电视剧主题曲 钢琴版)','X (《Y》变速故事曲)'])assert.equal(recordingScore(song,{...request,title}),-1,title);
});
test('two descriptions that name different works are two songs',()=>{
 const request={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',title:'三寸天堂 - 《步步驚心》電視劇片尾曲',artist:'Ivyan',album:'無·果',duration:288,creditedArtistNames:['Ivyan'],creditedArtistsComplete:true};
 const song={source:'lrclib',id:'1',title:'三寸天堂',artist:'Ivyan',album:'无·果',duration:288};
 for(const title of ['三寸天堂','三寸天堂 (《步步惊心》电视剧片尾曲)','三寸天堂 (电视剧《步步惊心》主题曲)'])assert.ok(recordingScore({...song,title},request)>=0,title);
 for(const title of ['三寸天堂 (《另一部》电视剧片尾曲)','三寸天堂 - 电视剧《另一部》片尾曲'])assert.equal(recordingScore({...song,title},request),-1,title);
 assert.equal(sameSpotifyTitle('三寸天堂 (《另一部》电视剧片尾曲)',request.title),false);
 assert.ok(sameSpotifyTitle('有点甜 (《微微一笑很倾城》电视剧插曲)','有点甜 (《萌三国》网游主题曲|《微微一笑很倾城》电视剧插曲)'),'a shared work is the same song');
});
test('a live version keeps its album across a release-level live marker only',()=>{
 const request={title:'一路生花 - Live',album:'天赐的声音第三季 (第12期Live)'};
 assert.ok(sameIdentityAlbum({title:'一路生花 (Live)',album:'天赐的声音第三季 第12期'},request));
 assert.ok(sameIdentityAlbum({title:'Song (Live)',album:'Album'},{title:'Song - Live',album:'Album (Live)'}));
 assert.ok(sameIdentityAlbum({title:'Song (Live)',album:'Album - Live'},{title:'Song - Live',album:'Album'}));
 for(const [song,album] of [[{title:'一路生花 (Live)',album:'天赐的声音第三季 第11期'},request.album],[{title:'一路生花 (Live)',album:'天赐的声音3'},request.album],
  [{title:'一路生花',album:'天赐的声音第三季 第12期'},request.album],[{title:'Song (Live)',album:'Al'},'Alive'],[{title:'Song (Live)',album:'Album (Remix)'},'Album (Live)'],
  // The caption marker follows Han text only; brackets must pair.
  [{title:'Song (Live)',album:'Show Deluxe'},'Show (Deluxe Live)'],[{title:'Song (Live)',album:'Album (1)'},'Album (1Live)'],[{title:'Song (Live)',album:'Album'},'Album (Live'],[{title:'Song (Live)',album:'Album'},'Album - Live)']])
  assert.equal(sameIdentityAlbum(song,{title:request.title,album}),false,JSON.stringify(song));
});
test('an episode numbered in Han numerals or digits is one release, and nothing else changes',()=>{
 // Spotify `时光音乐会.老友记 (第十期 live)`, QQ `时光音乐会·老友记 第10期`.
 const live={title:'街角的祝福 - Live',album:'时光音乐会.老友记 (第十期 live)'};
 assert.ok(sameIdentityAlbum({title:'街角的祝福 (Live)',album:'时光音乐会·老友记 第10期'},live));
 assert.ok(sameIdentityAlbum({title:'他不懂 (Live)',album:'时光音乐会 第6期'},{title:'他不懂 - Live',album:'时光音乐会 (第六期Live)'}));
 for(const [han,digits] of [['第一期','第1期'],['第十期','第10期'],['第十一期','第11期'],['第二十期','第20期'],['第二十五集','第25集'],
  ['第一百期','第100期'],['第一百零五期','第105期'],['第两百期','第200期'],['第一〇期','第10期'],['第一〇一期','第101期'],['第06期','第6期'],['第三季','第3季'],['第七場','第7场']])
  assert.ok(sameReleaseName('歌会 '+han,'歌会 '+digits),han);
 // Another episode, another unit, a malformed numeral, a numeral outside a
 // complete marker, or any other difference stays another release.
 for(const [a,b] of [['第十期','第11期'],['第六期','第16期'],['第十期','第1期'],['第六期','第6集'],['第十十期','第20期'],['第二三十期','第30期'],
  ['十期','10期'],['第十','第10'],['第六期上','第6期下'],['第六期','第6期 Deluxe'],['第一季 第三期','第1季 第4期'],
  // Two digits without a written zero can name two episodes; a zero cannot lead a unit.
  ['第三四期','第34期'],['第零十期','第10期'],['第零十期','第0期']])
  assert.equal(sameReleaseName('歌会 '+a,'歌会 '+b),false,a+' '+b);
 // The live marker after a space is release-level only when both titles say live.
 assert.equal(sameIdentityAlbum({title:'街角的祝福',album:'时光音乐会·老友记 第10期'},{title:'街角的祝福',album:live.album}),false);
 assert.equal(sameReleaseLabel({title:'Song (Live)',album:'Show Deluxe'},{title:'Song - Live',album:'Show (Deluxe live)'}),false);
});
test('a soundtrack may name its medium before or after the quoted work',()=>{
 assert.ok(sameIdentityAlbum({title:'相拥',album:'狐妖小红娘月红篇 电视剧原声带'},{title:'相拥',album:'电视剧《狐妖小红娘月红篇》原声带'}));
 // The shared soundtrack check reads it for any provider's row.
 const described={title:'星空 (《山河》电视剧插曲)',album:'电视剧《山河》原声带'};
 assert.ok(bareSoundtrackMatch({source:'netease',title:'星空',album:'山河 电视剧原声带'},described));
 assert.equal(bareSoundtrackMatch({source:'netease',title:'星空',album:'山河 电影原声带'},described),false);
 for(const [a,b] of [['電視劇《山河》原聲帶','山河 电视剧原声带'],['电影《山河》原声大碟','《山河》电影原声大碟'],['影视剧《山河》原声带','山河影视剧原声带'],
  ['网剧《山河》OST','山河 网剧 OST'],['剧集《山河》原声音乐专辑','山河 剧集原声音乐专辑']]) {
  assert.ok(sameReleaseName(a,b),a);assert.ok(sameReleaseName(b,a),b);
 }
 // Another work, medium or label, a prefix that is not a medium, no quoted
 // work, or a label that is no soundtrack stays another release.
 for(const [a,b] of [['电视剧《山河》原声带','山河2 电视剧原声带'],['电视剧《山河》原声带','山 电视剧原声带'],['电影《山河》原声带','山河 电视剧原声带'],
  ['电视剧《山河》原声带','山河 电视剧原声大碟'],['电视剧《山河》原声带','山河 原声带'],['周深《山河》原声带','山河 周深原声带'],
  ['电视剧山河原声带','山河 电视剧原声带'],['电视剧《山河》主题曲','山河 电视剧主题曲'],['电视剧《山河》原声带 (Live)','山河 电视剧原声带'],
  ['电视剧《山河》《乙》原声带','山河乙 电视剧原声带']])
  assert.equal(sameReleaseName(a,b),false,a+' '+b);
});
test('QQ can file a self-titled theme single on its soundtrack only with the same description as subtitle',()=>{
 const request={recordingProvider:'spotify',title:'同我 (《尚公主》影视剧言尚人物主题曲)',album:'同我 (《尚公主》影视剧言尚人物主题曲)'};
 const row={source:'qq',title:'同我',album:'尚公主 影视原声带',subtitle:'《尚公主》影視劇言尚人物主題曲'};
 assert.ok(qqSoundtrackOfSingle(row,request));
 assert.ok(qqSoundtrackOfSingle({...row,subtitle:undefined},request,{pendingSubtitle:true}),'a pending subtitle permits the detail read');
 for(const change of [{subtitle:undefined},{subtitle:''},{subtitle:'《尚公主》影视剧插曲'},{subtitle:'《尚公主》影视剧言尚人物主题曲 (Live)'},
  {subtitle:'《驸马》影视剧言尚人物主题曲'},{album:'驸马 影视原声带'},{album:'尚公主'},{album:'尚公主 影视原声带 (Live)'},{title:'同我 (Live)'},
  {title:'同你'},{source:'netease'}])
  assert.equal(qqSoundtrackOfSingle({...row,...change},request),false,JSON.stringify(change));
 for(const change of [{album:'同我'},{title:'同我',album:'同我 - Single'},{title:'同我 (《尚公主》影视剧言尚人物主题曲)(《驸马》电视剧插曲)'},{recordingProvider:'apple'}])
  assert.equal(qqSoundtrackOfSingle(row,{...request,...change}),false,JSON.stringify(change));
});
test('a self-titled theme single shares its work\'s soundtrack album',()=>{
 const request={title:'全世界的雨 (《八仙！》电影主题曲)',album:'全世界的雨 (《八仙！》电影主题曲)'};
 for(const album of ['八仙！ 电影原声专辑','八仙 OST','八仙！ Original Motion Picture Soundtrack','八仙！电影原声带'])
  assert.ok(sameIdentityAlbum({title:'全世界的雨',album},request),album);
 assert.ok(sameIdentityAlbum({title:'石楠小札',album:'玉簟秋 电视剧原声音乐专辑'},{title:'石楠小札 (《玉簟秋》电视剧燃心守护曲)',album:'石楠小札 (《玉簟秋》电视剧燃心守护曲)'}));
 assert.ok(sameIdentityAlbum({title:'借影',album:'嫁金钗 影视原声带'},{title:'借影 (《嫁金钗》电视剧恸情曲)',album:'借影 (《嫁金钗》电视剧恸情曲)'}));
 // Another work, an artist collection, a live soundtrack, a single that is not
 // self-titled, or a title naming two works.
 for(const album of ['八仙！','八仙传 电影原声专辑','周深 精选集','八仙！ 电影原声专辑 (Live)'])
  assert.equal(sameIdentityAlbum({title:'全世界的雨',album},request),false,album);
 assert.equal(sameIdentityAlbum({title:'全世界的雨',album:'八仙！ 电影原声专辑'},{title:request.title,album:'八仙！ 影视金曲'}),false);
 assert.equal(sameIdentityAlbum({title:'X',album:'甲 电影原声专辑'},{title:'X (《甲》《乙》主题曲)',album:'X (《甲》《乙》主题曲)'}),false);
 // The dash form names its work too.
 const dash={title:'三寸天堂 - 《步步驚心》電視劇片尾曲',album:'三寸天堂 - 《步步驚心》電視劇片尾曲'};
 assert.ok(sameIdentityAlbum({title:'三寸天堂',album:'步步惊心 电视剧原声带'},dash));
 assert.equal(sameIdentityAlbum({title:'三寸天堂',album:'另一部 电视剧原声带'},dash),false);
});
test('a dash theme description may name its medium before or after the work',()=>{
 for(const raw of ['三寸天堂 - 《步步驚心》電視劇片尾曲','三寸天堂 - 電視劇《步步驚心》片尾曲','Song - 《作品》电影主题曲','Song – 《作品》 网剧插曲','Song — 「作品」動畫主題歌'])
  assert.equal(stripThemeDescriptionSuffix(raw),raw.split(/\s+[-–—]\s+/u)[0],raw);
 // No medium, no theme role, an instrumental, a version after the description,
 // two works or an ordinary dash subtitle stay part of the title.
 for(const raw of ['三寸天堂 - 《步步驚心》片尾曲','Song - 《作品》電視劇','Song - 《作品》電視劇伴奏','三寸天堂 - 《步步驚心》電視劇片尾曲 (Live)',
  'Song - 《甲》《乙》电视剧主题曲','Song - Remastered','Song - 電視劇片尾曲'])
  assert.equal(stripThemeDescriptionSuffix(raw),raw,raw);
 const parsed=parseRecordingTitle('三寸天堂 - 《步步驚心》電視劇片尾曲',{themeSuffix:true});
 assert.deepEqual(parsed.rules,['theme_description_suffix']);assert.deepEqual(parsed.descriptions,['《步步驚心》電視劇片尾曲']);
 assert.equal(parseRecordingTitle('三寸天堂 - 《步步驚心》電視劇片尾曲').title,'三寸天堂 - 《步步驚心》電視劇片尾曲','only the Spotify projection strips it');
});
test('opening and closing theme labels keep the work and version of the Spotify soundtrack',()=>{
 const title='光的方向 - 电视剧《长歌行》片头主题曲';
 const parsed=parseRecordingTitle(title,{themeSuffix:true});
 assert.equal(parsed.title,'光的方向');
 assert.deepEqual(parsed.descriptions,['电视剧《长歌行》片头主题曲']);
 assert.equal(parseRecordingTitle(title).title,title);
 assert.ok(sameSpotifyTitle('光的方向 (《长歌行》电视剧片头曲)',title));
 assert.equal(sameSpotifyTitle('光的方向 (《另一部》电视剧片头曲)',title),false);
 assert.equal(sameSpotifyTitle('光的方向 (Live)',title),false);
 for(const label of ['電視劇《甲》片頭主題曲','《甲》电影片尾主题曲','《甲》電視劇片尾主題歌','电视剧《甲》片头主题歌'])
  assert.equal(stripThemeDescriptionSuffix('Song - '+label),'Song',label);
 for(const label of ['电视剧《甲》片头主题曲 (Live)','电影《甲》片尾主题曲伴奏','《甲》片头主题曲','电视剧《甲》粤语片头主题曲','电视剧《甲」片头主题曲','网剧《甲》片头片尾曲'])
  assert.equal(stripThemeDescriptionSuffix('Song - '+label),'Song - '+label,label);
});
// Round 3 of the bilingual-title change.
test('Apple and other legacy requests also treat two different works as two songs',()=>{
 const base={artist:'Singer',album:'Album',duration:200};
 for(const [a,b] of [['X (《甲》电视剧守护曲)','X (《乙》电视剧守护曲)'],['X (《甲》主题曲)','X (《乙》主题曲)'],['X - 电视剧《甲》主题曲','X - 电视剧《乙》主题曲'],['X - 《甲》电视剧主题曲','X (《乙》主题曲)']]) {
  assert.equal(recordingScore({...base,title:a,source:'qq'},{...base,title:b}),-1,a);
  // Not through catalog equivalence either (same album, duration and catalog ID).
  assert.equal(recordingScore({...base,title:a,source:'qq',artist:'Singer Name'},{...base,title:b,artist:'Name, Singer',catalog_id:'123'}),-1,a);
 }
 for(const [a,b] of [['X (《甲》主题曲)','X'],['X (《甲》电视剧守护曲)','X (电视剧《甲》片尾曲)'],['有点甜 (《微微一笑很倾城》电视剧插曲)','有点甜 (《萌三国》网游主题曲|《微微一笑很倾城》电视剧插曲)']])
  assert.ok(recordingScore({...base,title:a,source:'qq'},{...base,title:b})>=0,a);
});
test('a soundtrack single and release labels need explicit agreement and paired brackets',()=>{
 // A film theme is not on a series soundtrack (影视剧 and 动画 name neither).
 const single=title=>({title,album:title});
 assert.equal(sameIdentityAlbum({title:'神话',album:'神话 电视剧原声带'},single('神话 (《神话》电影主题曲)')),false);
 assert.equal(sameIdentityAlbum({title:'神话',album:'神话 电影原声带'},single('神话 (《神话》电视剧主题曲)')),false);
 for(const [album,title] of [['神话 原声带','神话 (《神话》电影主题曲)'],['神话 电视剧原声带','神话 (《神话》影视剧主题曲)'],['神话 动画原声带','神话 (《神话》电影主题曲)']])
  assert.ok(sameIdentityAlbum({title:'神话',album},single(title)),album);
 // An unpaired work bracket is not a description in either form.
 assert.equal(stripThemeDescriptionSuffix('神话 - 《神话」电影主题曲'),'神话 - 《神话」电影主题曲');
 assert.equal(sameIdentityAlbum({title:'神话',album:'神话 电影原声带'},single('神话 - 《神话」电影主题曲')),false);
 // The Han caption's live marker needs the caption's own opening bracket.
 assert.ok(sameIdentityAlbum({title:'Song (Live)',album:'Show 第12期'},{title:'Song - Live',album:'Show (第12期Live)'}));
 for(const album of ['Show (第12期Live]','Show [第12期Live)','Show 第12期Live)'])
  assert.equal(sameIdentityAlbum({title:'Song (Live)',album:'Show 第12期'},{title:'Song - Live',album}),false,album);
});

test('only the theme roles carry the language, soundtrack, episode and edition exemptions',()=>{
 for(const raw of ['Synthetic (《甲》中文守护曲)','Synthetic (《甲》原声故事曲)','Synthetic (《甲》第1话守护曲)','Synthetic (《甲》电视剧版守护曲)']) {
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).title,raw,raw);assert.equal(parseRecordingTitle(raw).title,raw,raw);
  assert.equal(sameSpotifyTitle('Synthetic',raw),false,raw);
  assert.equal(recordingScore({title:'Synthetic',artist:'Singer',album:'Album',duration:200,source:'qq'},{title:raw,artist:'Singer',album:'Album',duration:200}),-1,raw);
 }
 for(const raw of ['孤勇者 (《英雄聯盟：雙城之戰》動畫劇集中文主題曲)','X (电影《Y》原声主题曲)','X (《Y》影集版片尾曲)'])
  assert.notEqual(parseRecordingTitle(raw).title,raw,raw);
});
test('a work in straight or curly quotes counts; an unpaired work delimiter keeps the bracket',()=>{
 const base={artist:'Singer',album:'Album',duration:200};
 for(const [a,b] of [['X (電影"甲"片尾曲)','X (電影"乙"片尾曲)'],['X (电影“甲”主题曲)','X (电影《乙》主题曲)']]) {
  assert.equal(sameSpotifyTitle(a,b),false,a);
  assert.equal(recordingScore({...base,title:a,source:'qq'},{...base,title:b}),-1,a);
  assert.equal(recordingScore({...base,title:a,source:'qq',artist:'Singer Name'},{...base,title:b,artist:'Name, Singer',catalog_id:'123'}),-1,a);
 }
 assert.ok(sameSpotifyTitle('X (電影"甲"片尾曲)','X (电影《甲》主题曲)'));
 for(const raw of ['X (電影"甲片尾曲)','X (电影“甲片尾曲)','X (电影《甲片尾曲)','X (电影甲》片尾曲)'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).title,raw,raw);
});
test('Latin soundtrack labels name their medium; theme abbreviations name another rendition',()=>{
 const single=title=>({title,album:title});
 assert.equal(sameIdentityAlbum({title:'神话',album:'神话 Original Television Soundtrack'},single('神话 (《神话》电影主题曲)')),false);
 assert.equal(sameIdentityAlbum({title:'神话',album:'神话 Original Motion Picture Soundtrack'},single('神话 (《神话》电视剧主题曲)')),false);
 assert.ok(sameIdentityAlbum({title:'神话',album:'神话 Original Motion Picture Soundtrack'},single('神话 (《神话》电影主题曲)')));
 assert.ok(sameIdentityAlbum({title:'神话',album:'神话 Original Soundtrack'},single('神话 (《神话》电视剧主题曲)')));
 for(const raw of ['X (《Y》主题曲 Inst.)','X (《Y》主题曲 Inst)','X (《Y》主题曲 TV Size)','X (《Y》主题曲 Short)','X (《Y》主题曲 卡拉OK)','X (《Y》主题曲 KTV)','X (《Y》主题曲 Off Vocal)'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).title,raw,raw);
});

test('quoted works follow their roles, in every description form',()=>{
 // A quote with no role after it, a Latin edition word next to Han text, and
 // an unpaired quote in the English form keep the bracket.
 for(const raw of ['X (《甲》电视剧主题曲 “粤语”)','X (《甲》电视剧主题曲KTV)','X (《甲》主题曲Live版)','X (from the film "Alpha)','X (From "Alpha" "Beta)','X (电影【甲】主题曲)','X (电影〈甲〉主题曲)','X (电影‘甲’主题曲)','X (电影『甲主題歌)'])
  assert.deepEqual(parseRecordingTitle(raw,{themeSuffix:true}).descriptions,[],raw);
 assert.equal(sameSpotifyTitle('X','X (《甲》电视剧主题曲 “粤语”)'),false);
 assert.equal(sameSpotifyTitle('X','X (《甲》电视剧主题曲KTV)'),false);
 // Each work followed by its own role, a work whose name holds brackets, and 『』.
 for(const raw of ['有点甜 (《萌三国》网游主题曲|《微微一笑很倾城》电视剧插曲)','X (《【我推的孩子】》TV动画片头曲|第1话片尾曲)','X (电影『甲』主題歌)','X (From "Alpha")','X (From the Motion Picture Ocean’s Eleven)','X (From "Ocean’s Eleven")'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).descriptions.length,1,raw);
 // 『』 works conflict like any other quoted work.
 assert.equal(sameSpotifyTitle('X (电影『甲』主題歌)','X (电影『乙』主題歌)'),false);
 assert.equal(sameSpotifyTitle('X (电影『甲』主題歌)','X (电影《乙》主題歌)'),false);
 assert.ok(sameSpotifyTitle('X (电影『甲』主題歌)','X (电影《甲》主题曲)'));
});
test('two descriptions that name the same work in a film and a series are two songs',()=>{
 const spotify={recordingProvider:'spotify',artist:'Test',album:'Album',duration:120,creditedArtistNames:['Test']};
 const song={source:'qq',id:'1',artist:'Test',album:'Album',duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']};
 for(const [a,b] of [['Synthetic (《甲》电影故事曲)','Synthetic (《甲》电视剧故事曲)'],['Synthetic (电影《甲》主题曲)','Synthetic - 电视剧《甲》片尾曲'],['Synthetic (From the film "甲")','Synthetic (《甲》网剧主题曲)']]) {
  assert.equal(sameSpotifyTitle(a,b),false,a);
  assert.equal(recordingScore({...song,title:a},{...spotify,title:b}),-1,a);
  assert.equal(recordingScore({...song,title:a},{artist:'Test',album:'Album',duration:120,title:b}),-1,a);
 }
 // A medium on one side only, or 影视剧 (neither), does not conflict.
 for(const [a,b] of [['Synthetic (《甲》电影故事曲)','Synthetic (《甲》故事曲)'],['Synthetic (电影《甲》主题曲)','Synthetic (《甲》影视剧主题曲)']])
  assert.ok(sameSpotifyTitle(a,b),a);
});
// Sol's round-5 probes.
const policies=(a,b)=>{
 const spotify={recordingProvider:'spotify',artist:'Test',album:'Album',duration:120,creditedArtistNames:['Test']};
 const song={source:'qq',id:'1',artist:'Test',album:'Album',duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']};
 const base={artist:'Test',album:'Album',duration:120};
 return [sameSpotifyTitle(a,b),recordingScore({...song,title:a},{...spotify,title:b}),recordingScore({...base,title:a,source:'qq'},{...base,title:b}),
  recordingScore({...base,title:a,source:'qq',artist:'Test Name'},{...base,title:b,artist:'Name, Test',catalog_id:'123'})];
};
test('a dash description reads its work with the bracket grammar; a quote inside a work keeps the title',()=>{
 for(const raw of ['X - 电影『甲“旧名”』片尾曲','X (电影『甲“旧名”』片尾曲)','X - 电影《甲「旧名」》片尾曲'])
  assert.deepEqual(parseRecordingTitle(raw,{themeSuffix:true}).descriptions,[],raw);
 for(const [a,b] of [['X - 电影『甲“旧名”』片尾曲','X - 电影『乙“旧名”』片尾曲'],['X (电影『甲“旧名”』片尾曲)','X (电影『乙“旧名”』片尾曲)']])
  assert.deepEqual(policies(a,b),[false,-1,-1,-1],a);
 // The same work in either form, and in either quote, still matches.
 for(const [a,b] of [['X - 电影『甲』片尾曲','X (电影《甲》片尾曲)'],['X - 《甲》电视剧主题曲','X (电视剧“甲”主题曲)']])
  assert.equal(policies(a,b)[0],true,a);
});
test('media are compared on the shared work, beside an unrelated description',()=>{
 for(const [a,b] of [['Synthetic (《乙》电影主题曲)(《甲》电视剧故事曲)','Synthetic (《甲》电影主题曲)'],['X (《甲》电影主题曲|《乙》电视剧插曲)','X (《乙》电影插曲)']])
  assert.deepEqual(policies(a,b),[false,-1,-1,-1],a);
 // The shared work in the same medium, or with no medium on one side.
 for(const [a,b] of [['Synthetic (《乙》电视剧主题曲)(《甲》电影故事曲)','Synthetic (《甲》电影故事曲)'],['X (《甲》电影主题曲|《乙》电视剧插曲)','X (《乙》电视剧插曲)'],['X (《甲》电影主题曲|《乙》电视剧插曲)','X (《乙》插曲)']])
  assert.equal(policies(a,b)[0],true,a);
});
// Sol's round-6 probes.
test('a medium given to one work is compared only with that work; a label naming both media names neither',()=>{
 // Only one side gives 甲 a medium; 乙's medium does not stand in for it.
 for(const [a,b] of [['X (《甲》电影主题曲)','X (《甲》主题曲|《乙》电视剧插曲)'],['X (《甲》电影主题曲)','X (《甲》主题曲)(《乙》电视剧插曲)'],
  ['X (《甲》电影电视剧主题曲)','X (《甲》电视剧主题曲)'],['X (电影电视剧主题曲)','X (电视剧主题曲)']]) {
  const [title,...scores]=policies(a,b);
  assert.equal(title,true,a);assert.ok(scores.every(score=>score>=0),a);
 }
 // Without works on either side, one medium each still decides.
 assert.deepEqual(policies('X (电影主题曲)','X (电视剧主题曲)'),[false,-1,-1,-1]);
 // Neon's round-6 probe, and each work's own medium in a description that
 // names two: a role before a work ends the previous part, and a Latin work's
 // medium comes before it.
 assert.equal(policies('Synthetic (《甲》电影主题曲|《乙》插曲)','Synthetic (《乙》电视剧插曲)')[0],true);
 const latin='X (From the Film "Alpha" and the Television Series "Beta")';
 for(const [a,b] of [[latin,'X (《Alpha》电视剧主题曲)'],[latin,'X (《Beta》电影主题曲)'],['X (电影主题曲|电视剧《乙》插曲)','X (《乙》电影插曲)']])
  assert.deepEqual(policies(a,b),[false,-1,-1,-1],b);
 for(const [a,b] of [[latin,'X (《Alpha》电影主题曲)'],[latin,'X (《Beta》电视剧主题曲)'],['X (电影主题曲|电视剧《乙》插曲)','X (《乙》电视剧插曲)']])
  assert.equal(policies(a,b)[0],true,b);
});
test('a title describing its work in one medium is not that work\'s soundtrack album in the other, under every policy',()=>{
 const title='Synthetic (《甲》电影故事曲)';
 const spotify={recordingProvider:'spotify',artist:'Test',album:title,duration:120,creditedArtistNames:['Test'],title};
 const legacy={artist:'Test',album:title,duration:120,title};
 const source=album=>({source:'qq',id:'1',title:'Synthetic',artist:'Test',album,duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']});
 for(const album of ['甲 电视剧原声带','甲 Original Television Soundtrack']) {
  assert.equal(recordingScore(source(album),spotify),-1,album);
  const {creditedArtistNames:_n,creditedArtistIDs:_i,...plain}=source(album);
  assert.equal(recordingScore(plain,legacy),-1,album);
  assert.equal(recordingScore({...plain,artist:'Test Name'},{...legacy,artist:'Name, Test',catalog_id:'123',album}),-1,album);
  // The other direction: a source title naming a film, a series album requested.
  assert.equal(recordingScore({...source(album),title,album:title},{...spotify,title:'Synthetic',album}),-1,album);
 }
 // The same medium, a neutral label, another work's album, and a mixed label.
 for(const album of ['甲 电影原声带','甲 原声带','甲乙 电视剧原声带','乙 电视剧原声带','甲 Original Motion Picture Soundtrack'])
  assert.ok(recordingScore(source(album),spotify)>=0,album);
});
test('a work\'s medium ends with its own role; a role outside every work is a description without a work',()=>{
 // Sol's round-7 probe: the trailing workless role no longer takes 甲's film
 // away, in one bracket as in two.
 for(const [a,b] of [['Synthetic (《甲》电影故事曲|电视剧插曲)','Synthetic (《甲》电视剧故事曲)'],['Synthetic (《甲》电影故事曲)(电视剧插曲)','Synthetic (《甲》电视剧故事曲)']]) {
  assert.deepEqual(policies(a,b),[false,-1,-1,-1],a);assert.deepEqual(policies(b,a),[false,-1,-1,-1],a);
 }
 assert.equal(policies('Synthetic (《甲》电影故事曲|电视剧插曲)','Synthetic (《甲》电影故事曲)')[0],true);
 // A soundtrack single compares its work's own medium, not another
 // description's: `(电影插曲)` beside `《甲》主题曲` does not refuse 甲's series
 // album, and 甲's own film still does.
 const single=title=>({title,album:title});
 assert.ok(sameIdentityAlbum({title:'X',album:'甲 电视剧原声带'},single('X (《甲》主题曲)(电影插曲)')));
 assert.ok(sameIdentityAlbum({title:'X',album:'甲 电视剧原声带'},single('X (《甲》主题曲|电影插曲)')));
 assert.equal(sameIdentityAlbum({title:'X',album:'甲 电视剧原声带'},single('X (《甲》电影主题曲|电视剧插曲)')),false);
 assert.ok(sameIdentityAlbum({title:'X',album:'甲 电影原声带'},single('X (《甲》电影主题曲|电视剧插曲)')));
});
test('a qualifier outside the closed list keeps the bracket, so another arrangement or recording is not the plain song',()=>{
 // Sol's round-7 probes: `重編` and `另錄` named another arrangement and
 // recording; 72b57db refused both, and so does every policy here.
 for(const title of ['Synthetic (《甲》电视剧重編故事曲)','Synthetic (《甲》电视剧另錄故事曲)','Synthetic (《甲》电视剧重编主题曲)'])
  assert.deepEqual(policies('Synthetic',title),[false,-1,-1,-1],title);
 // The closed qualifiers still read: role words and the listed mood words.
 for(const title of ['Synthetic (《甲》电视剧燃心守护曲)','Synthetic (《甲》影视剧宿命救赎曲)','Synthetic (電影《熱辣滾燙》熱辣陪伴曲)','Synthetic (《甲》动画电影印象曲)'])
  assert.equal(policies('Synthetic',title)[0],true,title);
});
test('the soundtrack-album medium refusal reads more label wording than the equivalence admits',()=>{
 // Sol's round-7 probes: `drama` and 电视连续剧 name a series.
 const title='Synthetic (《甲》电影故事曲)';
 const spotify={recordingProvider:'spotify',artist:'Test',album:title,duration:120,creditedArtistNames:['Test'],title};
 const legacy={artist:'Test',album:title,duration:120,title};
 const source=album=>({source:'qq',id:'1',title:'Synthetic',artist:'Test',album,duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']});
 for(const album of ['甲 Original Drama Soundtrack','甲 电视连续剧原声带','甲 電視連續劇原聲帶','甲 网络剧原声','甲 TV Series Soundtrack','甲 电视剧 OST']) {
  assert.equal(recordingScore(source(album),spotify),-1,album);
  const {creditedArtistNames:_n,creditedArtistIDs:_i,...plain}=source(album);
  assert.equal(recordingScore(plain,legacy),-1,album);
  assert.equal(recordingScore({...source(album),title,album:title},{...spotify,title:'Synthetic',album}),-1,album);
 }
 // The same medium, another work, or wording after the label is not refused here.
 for(const album of ['甲 Original Film Soundtrack','甲乙 电视连续剧原声带','甲 Original Drama Soundtrack Vol. 2'])
  assert.ok(recordingScore(source(album),spotify)>=0,album);
 // The equivalence itself does not widen: a series single is not on `甲
 // Original Drama Soundtrack` through it.
 assert.equal(sameIdentityAlbum({title:'X',album:'甲 Original Drama Soundtrack'},{title:'X (《甲》电视剧主题曲)',album:'X (《甲》电视剧主题曲)'}),false);
});
test('wording after a work\'s role that names no role is still that work\'s, up to the next separator',()=>{
 // Sol's round-8 probe: `- 电影` after 甲's role describes 甲 as a film, in
 // the title, album and soundtrack-single paths.
 const media=raw=>{const d=describedMedia(parseRecordingTitle(raw,{themeSuffix:true}));return [Object.fromEntries([...d.works].map(([k,v])=>[k,[...v]])),[...d.workless]];};
 assert.deepEqual(media('X (《甲》主题曲 - 电影)'),[{甲:['film']},[]]);
 assert.deepEqual(media('X (《甲》主题曲|电影)'),[{甲:['film']},[]]);
 assert.deepEqual(media('X (《甲》主题曲 - 电影|《乙》插曲)'),[{甲:['film'],乙:[]},[]]);
 assert.deepEqual(media('X (《甲》主题曲 - 电影|电视剧《乙》插曲)'),[{甲:['film'],乙:['series']},[]]);
 assert.deepEqual(media('X (《甲》电影故事曲|电视剧插曲)'),[{甲:['film']},['series']]);
 assert.deepEqual(media('X (《甲》主题曲 电视剧《乙》插曲)'),[{甲:[],乙:['series']},[]]);
 // Neon's round-8 note: Latin wording after a work, up to `and`, is that work's.
 assert.deepEqual(media('X (From "Alpha" the Film and "Beta")'),[{alpha:['film'],beta:[]},[]]);
 assert.deepEqual(media('X (From "Alpha" the Film and "Beta" the Series)'),[{alpha:['film'],beta:['series']},[]]);
 assert.deepEqual(media('X (From the Film "Alpha" and the Television Series "Beta")'),[{alpha:['film'],beta:['series']},[]]);
 assert.equal(policies('Synthetic (From "Alpha" the Film and "Beta")','Synthetic (From the Television Series "Beta")')[0],true);
 const title='Synthetic (《甲》主题曲 - 电影)';
 assert.deepEqual(policies(title,'Synthetic (《甲》电视剧主题曲)'),[false,-1,-1,-1]);
 assert.equal(policies(title,'Synthetic (《甲》电影主题曲)')[0],true);
 const spotify={recordingProvider:'spotify',artist:'Test',album:title,duration:120,creditedArtistNames:['Test'],title};
 const legacy={artist:'Test',album:title,duration:120,title};
 const source=album=>({source:'qq',id:'1',title:'Synthetic',artist:'Test',album,duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']});
 for(const album of ['甲 电视剧原声带','甲 Original Television Soundtrack']) {
  assert.equal(recordingScore(source(album),spotify),-1,album);
  const {creditedArtistNames:_n,creditedArtistIDs:_i,...plain}=source(album);
  assert.equal(recordingScore(plain,legacy),-1,album);
  assert.equal(sameIdentityAlbum({title:'Synthetic',album},{title,album:title}),false,album);
 }
 assert.ok(recordingScore(source('甲 电影原声带'),spotify)>=0);
 assert.ok(sameIdentityAlbum({title:'Synthetic',album:'甲 电影原声带'},{title,album:title}));
});
test('a Latin description or a theme role naming another edition or recording keeps the bracket',()=>{
 // Sol's round-8 probes: the Latin `from` form had no rendition guard, and
 // `重新灌錄` (re-recorded) was not listed; 72b57db refused both against the
 // listed song role, and so does every policy here.
 for(const title of ['Synthetic (From "Alpha" - TV Size)','Synthetic (From "Alpha" Extended)','Synthetic (From the Series Alpha - English Version)','Synthetic (《Alpha》电视剧重新灌錄主題曲)',
   'Synthetic (《Alpha》电视剧重新演绎主题曲)','Synthetic (《Alpha》电视剧重录主题曲)','Synthetic (《Alpha》电视剧收录版主题曲)']) {
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
  assert.deepEqual(policies(title,'Synthetic (《Alpha》电视剧故事曲)'),[false,-1,-1,-1],title);
  assert.deepEqual(policies(title,'Synthetic'),[false,-1,-1,-1],title);
 }
 // A lead, soundtrack wording and a documentary are not renditions.
 for(const title of ['X (From "Alpha" Original Soundtrack)','X (Theme from "Alpha")','X (Love Theme from Alpha)','X (From the Motion Picture Ocean’s Eleven)','X (From "Alpha" OST)','光亮（大型紀錄片《紫禁城》主題歌）','X (纪录片《Y》主题曲)'])
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
 // Opus's round-9 probes: a medium in the lead that shares an edition word
 // (`Radio Drama`, `TV Special`) and a documentary film (纪录电影) are
 // descriptions, and admit the plain song as on 72b57db; an edition after
 // them still keeps the bracket.
 for(const title of ['X (From the Radio Drama "Alpha")','X (From the TV Special "Alpha")','X (纪录电影《甲》主题曲)','X (紀錄電影《甲》主題曲)']) {
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
  assert.equal(policies(title,'X')[0],true,title);
  assert.ok(policies(title,'X')[2]>=0,title);
 }
 assert.equal(describedMedia(parseRecordingTitle('X (From the Radio Drama "Alpha")')).works.get('alpha')?.has('series'),true);
 assert.equal(describedMedia(parseRecordingTitle('X (纪录电影《甲》主题曲)')).works.get('甲')?.has('film'),true);
 for(const title of ['X (From the Radio Drama "Alpha" - Radio Edit)','X (From the TV Special "Alpha" - Extended)','X (纪录电影《甲》重录主题曲)'])
  assert.deepEqual(policies(title,'X'),[false,-1,-1,-1],title);
});
test('a Latin description is held to Han and hyphenated edition wording too',()=>{
 // Sol's and Neon's round-9 probes: the Latin `from` branch read only Latin
 // edition words, and only spaced ones.
 for(const title of ['Synthetic (From "Alpha" 重新灌錄主題曲)','Synthetic (From "Alpha" - TV-Size)','Synthetic (From "Alpha" - 粤语版)','Synthetic (From "Alpha" - 钢琴版)',
   'Synthetic (From "Alpha" - 重录)','Synthetic (From 《Alpha》 粤语版)','Synthetic (《Alpha》主题曲 TV-Size)']) {
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
  assert.deepEqual(policies(title,'Synthetic (《Alpha》电视剧故事曲)'),[false,-1,-1,-1],title);
  assert.deepEqual(policies(title,'Synthetic'),[false,-1,-1,-1],title);
 }
 // Han soundtrack and role wording is not an edition.
 for(const title of ['X (From "Alpha" 原声)','X (From "Alpha" 主题曲)','X (From 纪录片《Alpha》)'])
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
});
test('a description is split at its separators before its roles are read',()=>{
 const media=title=>{const {works,workless}=describedMedia(parseRecordingTitle(title,{themeSuffix:true}));return [Object.fromEntries([...works].map(([work,kinds])=>[work,[...kinds].sort()])),[...workless].sort()];};
 // Sol's round-9 probe: the separate series role is not Alpha's.
 const title='Synthetic (From "Alpha" the Film | 电视剧插曲)';
 assert.deepEqual(media(title),[{alpha:['film']},['series']]);
 for(const other of ['Synthetic (《Alpha》电视剧插曲)','Synthetic (From the Television Series "Alpha")'])
  assert.deepEqual(policies(title,other),[false,-1,-1,-1],other);
 assert.equal(policies(title,'Synthetic (《Alpha》电影插曲)')[0],true);
 assert.equal(sameIdentityAlbum({title:'Synthetic',album:'Alpha Original Television Soundtrack'},{title,album:title}),false);
 assert.ok(sameIdentityAlbum({title:'Synthetic',album:'Alpha Original Motion Picture Soundtrack'},{title,album:title}));
 // Neon's round-9 shapes. A role-less clause belongs to the clause before it:
 // after a workless role it names no work; after a work, that work.
 assert.deepEqual(media('X (主题曲 - 电影|《乙》插曲)'),[{乙:[]},['film']]);
 assert.deepEqual(media('X (《甲》主题曲/片尾曲 - 电影|《乙》插曲)'),[{甲:[],乙:[]},['film']]);
 assert.deepEqual(media('X (《甲》主题曲|电影|《乙》插曲)'),[{甲:['film'],乙:[]},[]]);
 assert.deepEqual(media('X (From "Alpha", Film and "Beta")'),[{alpha:['film'],beta:[]},[]]);
 assert.deepEqual(media('X (《甲》主题曲|电影主题曲|电视剧)'),[{甲:[]},['film','series']]);
 // Sol's round-9 note: `and` separates Han descriptions too.
 assert.deepEqual(media('X (《甲》主题曲 - 电影 and 《乙》插曲)'),[{甲:['film'],乙:[]},[]]);
 // Clauses before the first work lead it; a separator inside a work's name
 // does not split.
 assert.deepEqual(media('X (电影|《甲》主题曲)'),[{甲:['film']},[]]);
 assert.deepEqual(media('X (From the Film "Pride and Prejudice")'),[{prideandprejudice:['film']},[]]);
 assert.deepEqual(media('X (From "Alpha", the Netflix Series and "Beta")'),[{alpha:['series'],beta:[]},[]]);
});
test('a single whose work is described in two media is the soundtrack of neither',()=>{
 // Opus's round-9 probe: `《甲》电视剧主题曲 - 电影版` reads 甲 as both a series
 // and a film; its single matched both a film and a series soundtrack.
 for(const title of ['X (《甲》电视剧主题曲 - 电影版)','X (《甲》电视剧主题曲|电影)']) {
  assert.deepEqual([...describedMedia(parseRecordingTitle(title,{themeSuffix:true})).works.get('甲')].sort(),['film','series'],title);
  for(const album of ['甲 电影原声带','甲 电视剧原声带'])
   assert.equal(sameIdentityAlbum({title:'X',album},{title,album:title}),false,`${title} ${album}`);
 }
 // One medium still matches its own soundtrack.
 assert.ok(sameIdentityAlbum({title:'X',album:'甲 电视剧原声带'},{title:'X (《甲》电视剧主题曲)',album:'X (《甲》电视剧主题曲)'}));
});
test('影集 names a series',()=>{
 // Sol's round-8 probe: `影集版` (the series edition of a story also filmed)
 // was exempted as a rendition but read as no medium.
 const title='Synthetic (《甲》影集版片尾曲)';
 assert.deepEqual(policies(title,'Synthetic (《甲》电影主题曲)'),[false,-1,-1,-1]);
 assert.equal(policies(title,'Synthetic (《甲》电视剧主题曲)')[0],true);
 assert.equal(sameIdentityAlbum({title:'Synthetic',album:'甲 电影原声带'},{title,album:title}),false);
 const spotify={recordingProvider:'spotify',artist:'Test',album:title,duration:120,creditedArtistNames:['Test'],title};
 const source=album=>({source:'qq',id:'1',title:'Synthetic',artist:'Test',album,duration:120,creditedArtistNames:['Test'],creditedArtistIDs:['1']});
 assert.equal(recordingScore(source('甲 电影原声带'),spotify),-1);
 assert.equal(recordingScore(source('甲 影集原声带'),{...spotify,title:'Synthetic (《甲》电影主题曲)',album:'Synthetic (《甲》电影主题曲)'}),-1);
 assert.equal(mediumKind('电影集锦'),'film');
});
test('the dash form reads the same medium words as the bracket form',()=>{
 // Opus's round-8 note: 动画电影 and the other compound media also read in
 // Spotify's dash form; another arrangement still does not.
 assert.equal(policies('X','X - 动画电影《甲》主题曲')[0],true);
 assert.equal(policies('X','X - 网络剧《甲》片尾曲')[0],true);
 assert.deepEqual(policies('X','X - 动画电影《甲》重编主题曲'),[false,-1,-1,-1]);
});
test('straight and curly double quotes read a work in the dash form and the listed song roles too',()=>{
 for(const raw of ['X - 电视剧"甲"主题曲','X - “甲”电视剧主题曲','X (“甲”电视剧守护曲)','X ("甲"电视剧故事曲)','X (电视剧"甲"主题曲)'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).title,'X',raw);
 for(const raw of ['X - 电视剧“甲"主题曲','X - 电视剧"甲主题曲','X ("甲电视剧故事曲)','X (“甲"电视剧守护曲)'])
  assert.equal(parseRecordingTitle(raw,{themeSuffix:true}).title,raw,raw);
 // One grammar: the same work in any quote and either form matches, another work conflicts.
 for(const [a,b] of [['X - 电视剧"甲"主题曲','X (电视剧《甲》主题曲)'],['X - “甲”电视剧主题曲','X - 《甲》电视剧主题曲'],['X ("甲"电视剧故事曲)','X (《甲》电视剧故事曲)']])
  assert.equal(policies(a,b)[0],true,a);
 for(const [a,b] of [['X - 电视剧"甲"主题曲','X - 电视剧《乙》主题曲'],['X ("甲"电视剧故事曲)','X (《乙》电视剧故事曲)']])
  assert.deepEqual(policies(a,b),[false,-1,-1,-1],a);
});
test('an edition word written with any dash or joined is still an edition',()=>{
 // Sol's round-10 probes: an en dash hid `TV Size` and `Re-Recording` from the
 // rendition guard, so both editions matched the film theme.
 for(const title of ['Synthetic (From "Alpha" - TV–Size)','Synthetic (From "Alpha" Re–Recording)','Synthetic (From "Alpha" - Lo—Fi)',
   'Synthetic (From "Alpha" Re-Mix)','Synthetic (《Alpha》电影主题曲 TV–Size)','Synthetic (《Alpha》电影主题曲 Re–Recording)']) {
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
  assert.deepEqual(policies(title,'Synthetic (From the Motion Picture "Alpha")'),[false,-1,-1,-1],title);
  assert.deepEqual(policies(title,'Synthetic'),[false,-1,-1,-1],title);
 }
 // Punctuation that joins no edition word leaves a description alone.
 for(const title of ['X (From "Alpha" – Original Soundtrack)','X (From the Film "Ocean’s Eleven")','X (《甲》电视剧主题曲·片尾曲)'])
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
});
test('a Latin TV is television, as Television is',()=>{
 // Sol's round-10 probe: `TV Special` named no medium, so the TV special's
 // song matched the film theme and the film soundtrack.
 const title='Synthetic (From the TV Special "Alpha")';
 assert.deepEqual([...describedMedia(parseRecordingTitle(title,{themeSuffix:true})).works.get('alpha')],['series']);
 assert.deepEqual(policies(title,'Synthetic (From the Motion Picture "Alpha")'),[false,-1,-1,-1]);
 assert.equal(policies(title,'Synthetic (From the Television Special "Alpha")')[0],true);
 assert.ok(policies(title,'Synthetic')[1]>=0);
 assert.equal(sameIdentityAlbum({title:'Synthetic',album:'Alpha Original Motion Picture Soundtrack'},{title,album:title}),false);
 assert.ok(sameIdentityAlbum({title:'Synthetic',album:'Alpha Original Television Soundtrack'},{title,album:title}));
 // Only the whole word counts.
 assert.equal(mediumKind('ktv'),null);
 assert.deepEqual([...describedMedia(parseRecordingTitle('X (《甲》TV动画主题曲)',{themeSuffix:true})).works.get('甲')],['series']);
});
test('a quoted work needs its own role within its own clause',()=>{
 // Sol's round-10 probe: 乙 borrowed the film role across the separator, so
 // its single matched both 乙 soundtracks.
 for(const title of ['Synthetic (《乙》 | 电影主题曲)','Synthetic (《乙》、《丙》主题曲)','Synthetic (《乙》/电视剧插曲)']) {
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
  for(const album of ['乙 电影原声带','乙 电视剧原声带','乙 原声带'])
   assert.equal(sameIdentityAlbum({title:'Synthetic',album},{title,album:title}),false,`${title} ${album}`);
 }
 // A role in the work's own clause still counts, with wording in a later clause.
 for(const title of ['X (《乙》主题曲|电影)','X (《甲》主题曲/片尾曲)','X (《甲》主题曲|《乙》插曲)'])
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
});
test('a work named in both media in one part is the soundtrack single of neither, and still conflicts with neither title',()=>{
 // Sol's round-10 probe: `电影及电视剧` named both media in one part, so the
 // work had no medium and its single matched both soundtrack albums.
 const title='Synthetic (《甲》电影及电视剧主题曲)';
 assert.deepEqual([...describedMedia(parseRecordingTitle(title,{themeSuffix:true})).both],['甲']);
 for(const album of ['甲 电影原声带','甲 电视剧原声带'])
  assert.equal(sameIdentityAlbum({title:'Synthetic',album},{title,album:title}),false,album);
 assert.ok(sameIdentityAlbum({title:'Synthetic',album:'甲 原声带'},{title,album:title}));
 for(const other of ['Synthetic (《甲》电影主题曲)','Synthetic (《甲》电视剧主题曲)'])assert.equal(sameSpotifyTitle(title,other),true,other);
});
test('a stage, audio or theatrical medium and a Latin episode or short film are media, not renditions',()=>{
 // Opus's round-10 probe: 音乐剧, 剧场版, `Short Film` and `第2话` read as
 // renditions, so a plain title lost these descriptions (72b57db matched it).
 const media=title=>[...(describedMedia(parseRecordingTitle(title,{themeSuffix:true})).works.values().next().value??[])];
 for(const [title,kind,rendition] of [
  ['Synthetic (音乐剧《甲》主题曲)',null,' 钢琴版'],['Synthetic (话剧《甲》主题曲)',null,' 钢琴版'],['Synthetic (舞台剧《甲》插曲)',null,' 伴奏版'],
  ['Synthetic (有声剧《甲》主题曲)',null,' 钢琴版'],['Synthetic (聲優劇《甲》片尾曲)',null,' 伴奏版'],['Synthetic (童話劇《甲》主題曲)',null,' 鋼琴版'],
  ['Synthetic (舞剧《甲》主题曲)',null,' 钢琴版'],['Synthetic (剧场版《甲》中文主题曲)','film',' 钢琴版'],['Synthetic (劇場版「名探偵コナン」主題歌)','film',' TV Size'],
  ['Synthetic (《甲》剧场版主题曲)','film',' Live'],['Synthetic (From the Short Film "Alpha")','film',' - Piano Version'],
  ['Synthetic (From "Alpha" 第2话)',null,' Acoustic'],['Synthetic (From "Alpha" 剧场版)','film',' Live'],['Synthetic (From "Alpha" 原声音乐)',null,' - Instrumental'],
 ]) {
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
  assert.deepEqual(media(title),kind?[kind]:[],title);
  const [,spotifyScore,legacyScore]=policies('Synthetic',title);
  assert.ok(spotifyScore>=0&&legacyScore>=0,title);
  // One rendition after the medium still keeps the bracket.
  const edition=title.replace(/\)$/,rendition+')');
  assert.deepEqual(parseRecordingTitle(edition,{themeSuffix:true}).descriptions,[],edition);
  assert.deepEqual(policies('Synthetic',edition).slice(1,3),[-1,-1],edition);
 }
 // A theatrical edition is a film: its single is not on the series soundtrack.
 const theatrical='Synthetic (剧场版《甲》中文主题曲)';
 for(const [album,same] of [['甲 原声带',true],['甲 电影原声带',true],['甲 电视剧原声带',false]])
  assert.equal(sameIdentityAlbum({title:'Synthetic',album},{title:theatrical,album:theatrical}),same,album);
 // Underscores join an edition word as a dash does (Neon's round-10 probe).
 for(const title of ['Synthetic (From "Alpha" - TV_Size)','Synthetic (From "Alpha" - Minus_One)','Synthetic (《甲》电影主题曲 TV_Size)'])
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
});
test('a role before a work in its own clause leads the clauses before it, which name no work',()=>{
 // Neon's round-10 probe: `电影` jumped over the workless role onto 甲.
 const read=title=>{const {works,workless}=describedMedia(parseRecordingTitle(title,{themeSuffix:true}));return {works:Object.fromEntries([...works].map(([k,v])=>[k,[...v]])),workless:[...workless]};};
 assert.deepEqual(read('Synthetic (电影|主题曲 《甲》插曲)'),{works:{'甲':[]},workless:['film']});
 assert.deepEqual(read('Synthetic (电影|片尾曲 电视剧《甲》插曲)'),{works:{'甲':['series']},workless:['film']});
 // Without a role before the work, the leading clause is still the work's.
 assert.deepEqual(read('Synthetic (电影|《甲》主题曲)'),{works:{'甲':['film']},workless:[]});
});
test('a television film is a film, as 电视电影 is',()=>{
 // Opus's round-11 probe: `TV Movie` read as television and a movie, both
 // media, so the TV movie's song matched the series theme.
 for(const title of ['Synthetic (From the TV Movie "Alpha")','Synthetic (From the Television Film "Alpha")','Synthetic (From the Made-for-TV Movie "Alpha")']) {
  assert.deepEqual([...describedMedia(parseRecordingTitle(title,{themeSuffix:true})).works.get('alpha')],['film'],title);
  assert.deepEqual(policies(title,'Synthetic (From the Series "Alpha")'),[false,-1,-1,-1],title);
  assert.equal(policies(title,'Synthetic (From the Film "Alpha")')[0],true,title);
 }
 assert.deepEqual([...describedMedia(parseRecordingTitle('Synthetic (《甲》电视电影主题曲)',{themeSuffix:true})).works.get('甲')],['film']);
 assert.equal(mediumKind('alphaoriginaltelevisionmoviesoundtrack'),'film');
 assert.equal(mediumKind('alphaoriginaltelevisionsoundtrack'),'series');
});
test('a medium is set aside wherever it is written; a cut, a style or a version after it is another rendition',()=>{
 // Sol's round-11 probes: the media set aside in round 10 took `Director’s
 // Cut` and `音乐剧风格` with them, so the plain song matched both editions.
 for(const title of ['Synthetic (From the Short Film "Alpha" – Director’s Cut)','Synthetic (From the Short Film "Alpha" - Director\'s Cut)','Synthetic (From the Film "Alpha" - Final Cut)',
   'Synthetic (《甲》主题曲 音乐剧风格)','Synthetic (《甲》主题曲 中国风格)','Synthetic (音乐剧《甲》主题曲 摇滚风格)','Synthetic (《甲》音乐剧版主题曲)',
   // Sol's round-12 probes: an uncut edition.
   'Synthetic (From the Short Film "Alpha" - Uncut)','Synthetic (From the Short Film "Alpha" Uncut)','Synthetic (《甲》主题曲 Uncut)',
   // Sol's round-13 probes: a musical-style rendition and an excerpt.
   'Synthetic (《甲》主题曲 音乐剧式)','Synthetic (《甲》主题曲 音乐剧选段)','Synthetic (《甲》音乐剧节选)','Synthetic (《甲》主题曲 音乐剧风)',
   'Synthetic (From the Musical "Alpha" - Excerpt)','Synthetic (From the Musical "Alpha" - Excerpts)',
   // Sol's round-14 probes: a style after spacing or punctuation, and a cast
   // recording.
   'Synthetic (《甲》主题曲 音乐剧 风)','Synthetic (《甲》主题曲 音乐剧·风)','Synthetic (From the Musical "Alpha" - Original Cast Recording)',
   'Synthetic (From the Musical "Alpha" - Original Broadway Cast Recording)','Synthetic (《甲》音乐剧卡司主题曲)',
   // Opus's round-14 probes: a manner after the medium.
   'Synthetic (《甲》主题曲 音乐剧腔)','Synthetic (《甲》主题曲 音乐剧味)','Synthetic (《甲》主题曲 音乐剧范)','Synthetic (《甲》主题曲 音乐剧感)',
   // Sol's round-15 probes: a style after a film or series medium, Han or Latin.
   'Synthetic (《甲》电影·感主题曲)','Synthetic (《甲》电视剧风主题曲)','Synthetic (《甲》电影感主题曲)','Synthetic (From "Alpha" Film 风)',
   // Sol's round-16 probes: the other media the parser names, Han and Latin.
   'Synthetic (《甲》影集风片尾曲)','Synthetic (From "Alpha" TV Special 风)','Synthetic (《甲》连续剧风主题曲)','Synthetic (From "Alpha" Radio Drama 风)',
   // Neon's round-16 probes: opera, radio drama and a medium's own edition.
   'Synthetic (《甲》电影版风主题曲)','Synthetic (《甲》影集版风片尾曲)','Synthetic (《甲》歌剧风主题曲)','Synthetic (《甲》广播剧风插曲)',
   // Opus's round-17 probes: a possessive particle before the role.
   'Synthetic (《甲》电视剧风的主题曲)','Synthetic (《甲》电视剧风之主题曲)','Synthetic (《甲》电视剧风の主题曲)',
   // Sol's round-17 probes: a style before a particle and a role, a role
   // position, or a theme role's own language.
   'Synthetic (《甲》音乐剧式的片尾曲)','Synthetic (《甲》音乐剧式片头主题曲)','Synthetic (《甲》电视剧风中文主题曲)',
   // Neon's round-17 probes: a style before a theme role's exemptions, or
   // Latin wording.
   'Synthetic (《甲》音乐剧式中文主题曲)','Synthetic (《甲》音乐剧风原声主题曲)','Synthetic (《甲》电影风中文主题曲)','Synthetic (《甲》电视剧风原声主题曲)',
   'Synthetic (《甲》电影风第1话片尾曲)','Synthetic (From "Alpha" Film 风OST)','Synthetic (From "Alpha" Film 风原声)',
   // Round 18: role qualifiers and positions, a medium's edition.
   'Synthetic (《甲》电视剧风宣传曲)','Synthetic (《甲》电视剧风片尾主题曲)','Synthetic (《甲》电视剧风影集版片尾曲)',
   // Opus's round-18 probes that stay refusals: a particle before spacing, a
   // role position, an episode or an edition, and a qualifier without one.
   'Synthetic (《甲》电视剧风的 主题曲)','Synthetic (《甲》电影风片中插曲)','Synthetic (《甲》电影风第一集片尾曲)','Synthetic (《甲》电视剧风电影版主题曲)',
   'Synthetic (《甲》电视剧风故事主题曲)',
   // Sol's round-18 probes: description words together after a style, and a
   // style before a quoted work in a `from` phrase.
   'Synthetic (《甲》电视剧风片头中文主题曲)','Synthetic (《甲》电影感片头第1话主题曲)','Synthetic (From the Film – 风 "Alpha")','Synthetic (From the Film 风 "Alpha")',
   // Neon's round-18 probes: a medium or theatrical edition after a style.
   'Synthetic (《甲》音乐剧式电影主题曲)','Synthetic (《甲》音乐剧风电视剧主题曲)','Synthetic (《甲》电影风剧场版主题曲)','Synthetic (From "Alpha" Film 风剧场版)',
   // Round 19: anything may follow the role; a qualifier among other words
   // before it.
   'Synthetic (《甲》电视剧风插曲之一)','Synthetic (《甲》电视剧风故事中文主题曲)',
   // Sol's round-19 probes: words that overlap (原声音乐 or 原声 and 音乐剧),
   // a spaced episode, a `the` clause without a `from` phrase, and a quoted
   // work after a hyphenated medium.
   'Synthetic (《甲》电视剧风原声音乐剧主题曲)','Synthetic (《甲》电影风故事第 1 话主题曲)','Synthetic (《甲》电影风故事第1话主题曲)',
   'Synthetic (《甲》主题曲 | the Film 风)','Synthetic (From the Made‑for‑TV Movie – 风 "Alpha")',
   // Opus's and Neon's round-19 probes: soundtrack album wording after a
   // style, and a `from` phrase's words that would cross `and`.
   'Synthetic (《甲》电视剧风原声带主题曲)','Synthetic (《甲》电影感原声大碟插曲)','Synthetic (《甲》电视剧风原声专辑主题曲)','Synthetic (《甲》电影风原声音乐专辑主题曲)',
   'Synthetic (From "Alpha" Film 风OST专辑)','Synthetic (《甲》电影风中文原声带主题曲)','Synthetic (From the Film Alpha and Film 风)','Synthetic (From the Series Alpha and Musical 腔)',
   'Synthetic (《甲》电视剧风故事第 1 话主题曲)',
   // Round 20: a season and the added qualifiers.
   'Synthetic (《甲》电视剧风第二季主题曲)','Synthetic (《甲》电视剧风同名主题曲)',
   // Opus's round-20 probes: an emoji after a style, a dash between two
   // clauses of a `from` phrase, and 专辑 on its own.
   'Synthetic (《甲》电视剧风🎵主题曲)','Synthetic (From "Alpha" Film 风🎬)','Synthetic (From the Anime—the Film 风)',
   'Synthetic (From the Anime–Film Series 风)','Synthetic (《甲》电视剧风专辑主题曲)','Synthetic (From "Alpha" Film 风🎵OST)',
   // Neon's round-20 probes: a dash or hyphen that ends a lead word, an emoji
   // after a style, and 影视原声.
   'Synthetic (From the Film Alpha— Film 风)','Synthetic (From the Film Alpha- Film 风)','Synthetic (From the Film- Film 风)',
   'Synthetic (《甲》电影风🎵主题曲)','Synthetic (From "Alpha" Film 风🎵)','Synthetic (《甲》电视剧风影视原声带主题曲)',
   // Opus's and Neon's round-21 probes: 影视 on its own and 电视原声 after a
   // style.
   'Synthetic (《甲》电视剧风影视主题曲)','Synthetic (《甲》电视剧风电视原声带主题曲)','Synthetic (《甲》电影风電視原聲音樂專輯主题曲)']) {
  assert.deepEqual(parseRecordingTitle(title,{themeSuffix:true}).descriptions,[],title);
  assert.deepEqual(policies('Synthetic',title),[false,-1,-1,-1],title);
 }
 // A medium written as a label, and a quoted work's own words, still describe.
 for(const title of ['Synthetic (大型紀錄片《紫禁城》主題歌)','Synthetic (《甲》纪录片主题曲)','Synthetic (From 纪录片《Alpha》)','Synthetic (From "Alpha" 剧场版)',
   'Synthetic (音乐剧《甲》主题曲)','Synthetic (From the Short Film "Alpha")','Synthetic (From the Film "Final Cut")',
   // Opus's round-12 probes: the anime-film labels and a medium followed by
   // another medium, 中文, soundtrack wording, an episode or a separator.
   'Synthetic (剧场版动画《甲》主题曲)','Synthetic (《甲》剧场版动画主题曲)','Synthetic (劇場版アニメ「甲」主題歌)','Synthetic (剧场版 动画《甲》主题曲)','Synthetic (《甲》剧场版中文主题曲)',
   'Synthetic (音乐剧 中文主题曲)','Synthetic (音乐剧电影《甲》主题曲)','Synthetic (纪录片电影《甲》主题曲)','Synthetic (From "Alpha" 剧场版 OST)','Synthetic (From "Alpha" 剧场版 Soundtrack)',
   'Synthetic (《甲》剧场版 - 主题曲)','Synthetic (《甲》剧场版·主题曲)','Synthetic (《甲》剧场版：主题曲)','Synthetic (《甲》音乐剧 第2话 插曲)',
   // Sol's round-12 probe: a medium before the `and` separator; a quoted work
   // named Uncut.
   'Synthetic (《甲》主题曲 音乐剧 and 《乙》插曲)','Synthetic (From the Film "Uncut")',
   // Round 14: a musical and a quoted work whose name holds a style or an
   // edition word still describe.
   'Synthetic (From the Musical "Alpha")','Synthetic (From the Broadway Musical "Alpha")','Synthetic (音乐剧《风之谷》主题曲)','Synthetic (From "Cast Away")',
   // Round 15: the ordinary film and series descriptions, and a quoted work
   // named with a style.
   'Synthetic (《甲》电影主题曲)','Synthetic (电视剧《风起陇西》主题曲)','Synthetic (From the Film "Style")',
   // Neon's round-15 probes: wording after a quoted work is not its medium's
   // style, as on 72b57db.
   'Synthetic (纪录片《甲》风味主题曲)','Synthetic (纪录片《甲》风光主题曲)','Synthetic (音乐剧《甲》感动主题曲)','Synthetic (音乐剧《甲》风华主题曲)','Synthetic (From the Film "Alpha" 风)',
   // Sol's round-16 probes: an unquoted work name and a word in another
   // clause are not the medium's style, as on 72b57db; nor is a word that
   // only starts with a style character, or a style past a clause separator.
   'Synthetic (From the TV Series 风起陇西)','Synthetic (《甲》主题曲 - 电影 | 感动插曲)','Synthetic (《甲》电视剧风云主题曲)','Synthetic (《甲》主题曲 音乐剧/风)',
   // Opus's round-16 probes: unquoted work names that start with a style or
   // manner character; and a medium's own edition without a style.
   'Synthetic (电视剧风吹半夏主题曲)','Synthetic (电视剧 风起陇西 主题曲)','Synthetic (动画 风之谷 主题曲)','Synthetic (电视剧味道主题曲)','Synthetic (Film 风之谷 主题曲)','Synthetic (《甲》电影版主题曲)',
   // Round 17: a particle counts only before a role, so a work name that
   // starts with one stays a description; two-character words do too.
   'Synthetic (动画 風の谷のナウシカ 主题曲)','Synthetic (电视剧 风的季节 主题曲)','Synthetic (《甲》电视剧风味主题曲)','Synthetic (《甲》电影感觉主题曲)',
   // Round 18: Sol's work position after a `from` phrase's medium, and
   // Neon's work name starting with 中 (not 中文).
   'Synthetic (From the Film 风)','Synthetic (Theme from the Film 风)','Synthetic (From the Motion Picture 风)','Synthetic (电影风中奇缘主题曲)',
   // Opus's round-18 probes: a qualifier after a particle reads as a work
   // name, and a `from` phrase's work follows one or two media words, in any
   // clause.
   'Synthetic (《甲》电视剧风的故事主题曲)','Synthetic (电视剧风之青春主题曲)','Synthetic (From the Musical Film 风)','Synthetic (From the Anime Film 风)',
   'Synthetic (From the Series 风 & the Film 风)','Synthetic (From "Alpha" Film & the Series 风)',
   // Sol's and Neon's round-18 probes: a `from` phrase's whole medium before
   // its work; the same descriptions without a style.
   'Synthetic (From the Made-for-TV Movie 风)','Synthetic (From the Documentary Film 风)','Synthetic (From the Original Motion Picture 风)',
   'Synthetic (From the Animated Film 风)','Synthetic (From the Anime Series 风)','Synthetic (From the Series 风 and the Film "Alpha")',
   'Synthetic (《甲》电视剧片头中文主题曲)','Synthetic (《甲》电影片头第1话主题曲)',
   // Sol's round-19 controls: the same descriptions without a style, a `the`
   // clause after a `from` phrase, and typographic hyphens.
   'Synthetic (《甲》电视剧原声音乐剧主题曲)','Synthetic (《甲》电影故事第 1 话主题曲)','Synthetic (《甲》主题曲 | From the Film 风)',
   'Synthetic (From the Series 风, and the Film 风)','Synthetic (From the Made‑for‑TV Movie 风)','Synthetic (From the Made‐for‐TV Movie 风)',
   // Round 20 controls: soundtrack album wording and a season without a
   // style, a `the` clause after `and` within a `from` phrase, and a
   // qualifier after a particle.
   'Synthetic (《甲》电视剧原声带主题曲)','Synthetic (《甲》电视剧第二季主题曲)','Synthetic (From the Film and the Anime 风)','Synthetic (《甲》电视剧风的同名主题曲)',
   // Round 21 controls: an emoji without a style, and the figure dash as a
   // hyphen.
   'Synthetic (《甲》电视剧🎵主题曲)','Synthetic (From the Made‒for‒TV Movie 风)',
   // Neon's round-20 controls: apostrophes within and after a lead word, and
   // 影视原声 without a style.
   "Synthetic (From the Rock'n'Roll Musical 风)",'Synthetic (From the Writers’ Film 风)','Synthetic (《甲》电视剧影视原声带主题曲)',
   // Round 22 controls: 影视 without a style, and a style followed by 影视城,
   // a work's name.
   'Synthetic (《甲》影视主题曲)','Synthetic (电视剧风影视城主题曲)','Synthetic (《甲》电视原声带主题曲)']) {
  assert.equal(parseRecordingTitle(title,{themeSuffix:true}).descriptions.length,1,title);
  const [same,...scores]=policies('Synthetic',title);
  assert.ok(same&&scores.every(score=>score>=0),title);
 }
});
test('a workless role clause takes the clauses before it as workless',()=>{
 // Neon's round-11 probe: `电影` jumped over `| 主题曲 |` onto 甲.
 const read=title=>{const {works,workless}=describedMedia(parseRecordingTitle(title,{themeSuffix:true}));return {works:Object.fromEntries([...works].map(([k,v])=>[k,[...v]])),workless:[...workless]};};
 assert.deepEqual(read('Synthetic (电影 | 主题曲 | 《甲》插曲)'),{works:{'甲':[]},workless:['film']});
 assert.deepEqual(read('Synthetic (电影 | 主题曲 | 电视剧《甲》插曲)'),{works:{'甲':['series']},workless:['film']});
});
test('a TV or theatrical soundtrack album label names its medium',()=>{
 // Sol's round-11 probe: `Original TV Soundtrack` and `剧场版原声带` named no
 // medium, so a bare row on them matched the other medium's theme.
 const score=(title,album)=>recordingScore({source:'qq',title:'Synthetic',artist:'Test',album,duration:120},{title,artist:'Test',album:'Album',duration:120});
 for(const [title,album,admitted] of [['Synthetic (From the Motion Picture "Alpha")','Alpha Original TV Soundtrack',false],['Synthetic (From the Motion Picture "Alpha")','Alpha (Original TV Series Soundtrack)',false],
   ['Synthetic (From the Motion Picture "Alpha")','Alpha Original TV Movie Soundtrack',true],['Synthetic (From the Television Series "Alpha")','Alpha Original TV Soundtrack',true],
   ['Synthetic (From the Television Series "Alpha")','Alpha Original TV Movie Soundtrack',false],['Synthetic (《甲》电视剧主题曲)','甲 剧场版原声带',false],['Synthetic (《甲》电视剧主题曲)','甲 劇場版原聲帶',false],
   ['Synthetic (《甲》电视剧主题曲)','甲 电视电影原声带',false],['Synthetic (《甲》电影主题曲)','甲 剧场版原声带',true],
   // Sol's round-12 probe: a made-for-TV film's album.
   ['Synthetic (From the Television Series "Alpha")','Alpha Made-for-TV Movie Soundtrack',false],['Synthetic (From the Television Series "Alpha")','Alpha Original Made-for-Television Movie Soundtrack',false],
   ['Synthetic (From the Motion Picture "Alpha")','Alpha Made-for-TV Movie Soundtrack',true]])
  assert.equal(score(title,album)>=0,admitted,`${title} ${album}`);
});

test('a theme naming one work and medium can identify two labels for its soundtrack',()=>{
 const request={title:'光的方向 - 电视剧《长歌行》片头主题曲',album:'《长歌行》影视原声大碟'};
 const source={title:'光的方向',album:'长歌行 电视剧原声带'};
 assert.ok(sameIdentityAlbum(source,request));
 assert.ok(sameIdentityAlbum({title:'光',album:'光影 電影原聲專輯'},
  {title:'光 (《光影》电影主题曲)',album:'《光影》影視原聲帶'}));
 for(const album of ['长歌行 电影原声带','长歌行2 电视剧原声带','长歌行 电视剧原声带 (Live)','长歌行 精选集','长歌行','长歌行 动画原声带'])
  assert.equal(sameIdentityAlbum({...source,album},request),false,album);
 for(const album of ['其他 影视原声大碟','长歌行 电影原声带','长歌行 电视原声精选','长歌行 影视原声带 (Deluxe)'])
  assert.equal(sameIdentityAlbum(source,{...request,album}),false,album);
 for(const title of ['光的方向','光的方向 (《长歌行》主题曲)','光的方向 (《长歌行》电影及电视剧主题曲)','光的方向 (《长歌行》电视剧主题曲) (《甲》电影主题曲)'])
  assert.equal(sameIdentityAlbum(source,{...request,title}),false,title);
});
