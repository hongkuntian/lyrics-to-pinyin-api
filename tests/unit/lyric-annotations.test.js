import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cleanLyrics} from '../../api/utils/lyric-quality.js';
import {LYRIC_NORMALIZATION_VERSION,hasEmbeddedLyricCredits,normalizeLyricAnnotations} from '../../api/utils/lyric-annotations.js';
const top={artist:'TOP Debut Boy Group',duration:271.291};
const rows=texts=>texts.map((text,i)=>({text,timestamp:i*4+1}));

test('document-local performer cue corpus preserves vocal timing and canonical identity',async()=>{
  const fixtures=JSON.parse(await readFile(new URL('../fixtures/performer-cue-grammar.json',import.meta.url),'utf8'));
  for(const fixture of fixtures) {
    const data={source:'netease',lines:rows(fixture.rows)};
    const context={artist:fixture.artist??'Other singer',title:fixture.title??''};
    const result=cleanLyrics(data,context);
    assert.deepEqual(result.lines.map(line=>line.text),fixture.visible.map(([,text])=>text),fixture.name);
    assert.deepEqual(result.lines.map(line=>line.timestamp),fixture.visible.map(([index])=>data.lines[index].timestamp),fixture.name);
    assert.deepEqual(cleanLyrics(result,context),result,fixture.name);
    assert.equal(hasEmbeddedLyricCredits({lines:result.lines.map(line=>({original:line.text})),
      song:{title:{original:context.title},artist:{original:context.artist}},
      song_details:{credits:result.credits},metadata:{lyric_structure:result.lyricStructure}}),false,fixture.name);
    assert.deepEqual(data.lines.map(line=>line.text),fixture.rows);
  }
});

test('bare opening titles are detected in stale cached responses',()=>{
  const context={title:'少年',artist:'Michael Wong & Gary Chaw'};
  const input={lines:rows(['少年','记忆中的那个少年'])};
  assert.equal(hasEmbeddedLyricCredits({song:{title:{original:context.title},artist:{original:context.artist}},
    lines:input.lines.map(line=>({original:line.text}))}),true);
});

test('later artist context resolves turns without retaining an inherited generic singer',()=>{
  const data={lines:rows(['合：','一起唱','Mira：','第一段','Noel：第二段','第三段'])};
  const context={artist:'Mira & Noel'};
  const fresh=cleanLyrics(data,context),partial=cleanLyrics(data);
  assert.deepEqual(cleanLyrics(partial,context),fresh);
  assert.deepEqual(fresh.lyricStructure.occurrences.map(o=>o.speakerID),['S1','S2','S3','S3']);
  assert.deepEqual(cleanLyrics(fresh,context),fresh);
});

test('assistant production and qualified vocal roles compose without song or contributor exceptions',()=>{
  const credits=[
    '制作助理：Practice contributor','助理制作人：Practice contributor',
    '製作助理 Production Assistant：Practice contributor','Assistant Producer（助理製作人）：Practice contributor',
    ...['和声','和音','合声','伴唱','背景人声'].flatMap(role=>
      ['编谱','编写','编曲','编排','编配','设计'].map(action=>`${role}${action}：Practice contributor`)),
    '和聲編譜：Practice contributor','合唱編排：Practice contributor',
    '和音编写及演唱：Practice contributor','和声编曲/录音：Practice contributor',
    'Harmony Arrangement：Practice contributor','Vocal Arrangement：Practice contributor',
    'Choral Arrangement：Practice contributor','Background Vocals Arranger：Practice contributor',
    '友情大合唱：张三/李四/Tiger','特邀合唱：Practice contributor',
    '特别伴唱：Practice contributor','嘉賓和音：Practice contributor',
    'Guest Backing Vocals：Practice contributor','Guest Choir：Practice contributor'
  ];
  const vocal={text:'一起唱',timestamp:20,vocalTiming:{end:22,segments:[
    {text:'一起唱',start:20,end:22,utf16Start:0,utf16Length:3}]}};
  for(const credit of credits) {
    const data={source:'netease',lines:[{text:credit,timestamp:0},vocal,{text:credit,timestamp:23}]};
    const result=cleanLyrics(data);
    assert.deepEqual(result.lines,[vocal],credit);
    assert.deepEqual(result.lyricStructure.sourceRows,[{text:vocal.text,timestamp:20}],credit);
    assert.deepEqual(result.credits.map(c=>c.original),[credit],credit);
    assert.equal(result.credits[0].source,'netease');
    assert.equal(hasEmbeddedLyricCredits({lines:[{original:credit}]}),true,credit);
    assert.deepEqual(cleanLyrics(result),result,credit);
  }
});

test('standalone recording codes use full ISRC syntax and remain available in Song details',()=>{
  for(const code of ['TWB819754502','USABC2612345','GB-Z99-04-00706','ISRC: US-ABC-26-12345',
    'ISRC：TW-C23-04-007-06','ＩＳＲＣ：ＵＳＡＢＣ２６１２３４５']) {
    const data={source:'netease',lines:rows(['一起唱',code,'慢慢听'])};
    const result=cleanLyrics(data);
    assert.deepEqual(result.lines,[data.lines[0],data.lines[2]],code);
    assert.equal(result.credits[0]?.role,'ISRC',code);
    assert.deepEqual(result.credits[0]?.contributors,[code.normalize('NFKC').replace(/^ISRC[:：]\s*/u,'')]);
    assert.equal(result.credits[0]?.original,code);
    assert.equal(hasEmbeddedLyricCredits({lines:[{original:code}]}),true,code);
    assert.deepEqual(cleanLyrics(result),result,code);
  }
});

test('new metadata families preserve ordinary prose, unknown labels, brackets and malformed codes',()=>{
  const vocals=['制作助理说：一起唱','制作Anything：一起唱','和声编谱着梦：一起唱',
    '和声编谱Anything：一起唱','友情大合唱的梦：一起唱','Production Assistant to my heart: you',
    'Harmony Arrangement of love: us','和声：一起唱',
    '[友情大合唱]','(和声编谱)','TWB81975450','TWB8197545020','TW-B81-97-54502 是我的暗号',
    '我的暗号 TWB819754502','123456789012','USABC2X12345','ABCD1234567',
    'ISRC: USABC2612345\n一起唱','USABC2612345\u2028一起唱','制作助理：Example\n一起唱'];
  for(const text of vocals) {
    const data={lines:rows(['开场','制作助理：Example',text,'和声编谱：Example','落幕'])};
    assert.deepEqual(cleanLyrics(data).lines,[data.lines[0],data.lines[2],data.lines[4]],text);
    assert.equal(hasEmbeddedLyricCredits({lines:[{original:text}]}),false,text);
  }
});

test('verified performed bodies retain credit-like roles and recording codes across cleanup passes',()=>{
  const texts=['制作助理：一起唱','和声编谱：一起唱','友情大合唱：一起唱','TWB819754502'];
  const data={lines:rows(texts.map(text=>`Eason Chan：${text}`))};
  const result=cleanLyrics(data,{artist:'Eason Chan'});
  assert.deepEqual(result.lines.map(line=>line.text),texts);
  assert.deepEqual(cleanLyrics(result,{artist:'Eason Chan'}),result);
  assert.equal(hasEmbeddedLyricCredits({lines:result.lines.map(line=>({original:line.text})),
    metadata:{lyric_structure:result.lyricStructure}}),false);
});

const composedCredits=['弦乐 助理：杨波(北京)','1st Violin：陈允、曾诚、王洋','2nd Violin：李博彦、严柯、史丹',
  'C.Bass：邵士玫、张小迪','ISRC：TW-C23-04-007-06','3rd Violins: Ensemble','Principal cello: Musician',
  'Assistant recording engineer: Engineer','弦樂錄音助理：楊波','Guitar technician: Musician',
  'Strings contractor: Ensemble','Recording assistant: Engineer'];
test('composed production roles and split ISRC leave performed text and measured cues intact',()=>{
  const vocal={text:'一起唱',timestamp:20,vocalTiming:{end:22,segments:[
    {text:'一起',start:20,end:21,utf16Start:0,utf16Length:2},
    {text:'唱',start:21,end:22,utf16Start:2,utf16Length:1}]}};
  for(const credit of composedCredits) {
    const data={source:'netease',lines:[{text:credit,timestamp:0},vocal,{text:credit,timestamp:23}]};
    const result=cleanLyrics(data);
    assert.deepEqual(result.lines,[vocal]);
    assert.deepEqual(result.lines[0].vocalTiming,vocal.vocalTiming);
    assert.equal(result.credits.length,1);
    assert.equal(result.credits[0].original,credit);
    assert.deepEqual(cleanLyrics(result),result);
    assert.equal(hasEmbeddedLyricCredits({lines:[{original:credit}]}),true);
  }
});
test('ordinary colon text survives even when surrounded by confirmed credits',()=>{
  const vocals=['我说：别哭','Unknown: 张三、李四','1st Violin sings: stay','弦乐助理在唱：一起唱',
    'Assistant to my heart: you','3rd time: I love you','Guitar hero: sing with me','Strings attached: stay',
    'ISRC：TW-C23-04-007-06 是我的暗号','ISRC: TW-C23-04-007-060','凌晨3:30','https://example.com',
    '和声：一起唱'];
  for(const text of vocals) {
    const data={lines:rows(['开场','编曲：制作人','混音：工程师',text,'录音室：Studio','作曲：作曲家','落幕'])};
    assert.deepEqual(cleanLyrics(data).lines,[data.lines[0],data.lines[3],data.lines[6]]);
  }
});
test('repairing a previously normalized source remaps provider translations by visible occurrence',()=>{
  const sourceRows=rows(['[Singer]','1st Violin: Ensemble','一起唱','一起唱']);
  const input={source:'netease',lines:sourceRows.slice(1),lyricStructure:{version:LYRIC_NORMALIZATION_VERSION,
    sourceRows,speakers:[],annotations:[],occurrences:sourceRows.slice(1).map((line,i)=>({
      sourceID:`L000${i+1}`,sourceIndex:i+1,sourceText:line.text,lyricText:line.text,sourcePrefix:'',speakerID:null,startsTurn:false}))},
    providerTranslation:{source:'netease',language:'en',kind:'provider',lines:[
      {sourceID:'L0001',sourceText:'1st Violin: Ensemble',text:'Credit translation'},
      {sourceID:'L0002',sourceText:'一起唱',text:'First sung occurrence'},
      {sourceID:'L0003',sourceText:'一起唱',text:'Repeated sung occurrence'}]}};
  const result=normalizeLyricAnnotations(input);
  assert.deepEqual(result.lines,input.lines.slice(1));
  assert.deepEqual(result.providerTranslation.lines,[
    {sourceID:'L0001',sourceText:'一起唱',text:'First sung occurrence'},
    {sourceID:'L0002',sourceText:'一起唱',text:'Repeated sung occurrence'}]);
  assert.deepEqual(normalizeLyricAnnotations(result),result);
  const creditOnly=normalizeLyricAnnotations({lines:[{text:'1st Violin: Ensemble'}],providerTranslation:{
    lines:[{sourceID:'L0001',sourceText:'1st Violin: Ensemble',text:'Credit translation'}]}});
  assert.equal(creditOnly.providerTranslation,undefined);
});

test('corroborated performance credits leave every source array at header, middle and footer',()=>{
  const credits=['男声：单色凌','戏腔：单色凌','和声：曾婕'];
  for(const texts of [[...credits,'一起唱','慢慢听'],['一起唱',...credits,'慢慢听'],['一起唱','慢慢听',...credits],
    ['男聲：單色凌','戲腔：單色凌','和聲：曾婕','一起唱']]) {
    const data={source:'netease',lines:rows(texts)};
    const result=cleanLyrics(data,{artist:'胡66'});
    assert.deepEqual(result.lines,data.lines.filter(l=>!l.text.includes('：')));
    assert.deepEqual(result.lyricStructure.sourceRows,result.lines);
    assert.equal(result.credits.length,3);
    assert.deepEqual(cleanLyrics(result,{artist:'胡66'}),result);
    assert.equal(hasEmbeddedLyricCredits({lines:data.lines.map(l=>({original:l.text}))}),true);
    assert.equal(hasEmbeddedLyricCredits({lines:result.lines.map(l=>({original:l.text}))}),false);
  }
});
test('unconfirmed voice names, sung cues and separated roles remain performed content',()=>{
  for(const texts of [['男声：一起唱','戏腔：一起唱','和声：一起唱'],['男声：单色凌','一起唱','戏腔：单色凌'],
    ['男声：单色凌','女声：曾婕'],['戏腔：单色凌'],['和声：曾婕']]) {
    const data={lines:rows(['开场',...texts,'落幕'])};assert.deepEqual(cleanLyrics(data).lines,data.lines);
    assert.equal(hasEmbeddedLyricCredits({lines:data.lines.map(l=>({original:l.text}))}),false);
  }
  const data={lines:rows(['张极Jeremy：男声：单色凌','张泽禹Zack：戏腔：单色凌'])};
  const first=cleanLyrics(data,top);
  assert.deepEqual(cleanLyrics(first,top),first);
  assert.equal(hasEmbeddedLyricCredits({lines:first.lines.map(l=>({original:l.text})),metadata:{lyric_structure:first.lyricStructure}},top),false);
});
test('server production roles cover the native credit families without admitting partial labels',()=>{
  const credits=['出品监制：Example','发行合作：Example','鼓录音室：Example','和声编写：Example','和声：郑楠(SBMS)',
    '管弦乐编写：Example','管弦乐团：Example','制作统筹：Example','后期制作：Example','母带后期处理：Example',
    '混音&母带处理工作室：Example','词/曲OP：Example','词/曲SP：Example','母带管理：Example','艺人经纪：Example',
    '出品方：Example','第二小提琴：Example','音乐统筹：Example','PGM：Example','OP：Example','SP：Example',
    '编曲 MUSIC ARRANGEMENT：Example','和声 BACKGROUND VOCALS：Example','笛 DIZI：Example'];
  const data={source:'netease',lines:rows(['一起唱',...credits,'慢慢听','出品监制着梦：一起唱','PGM is my name: hello','落幕'])};
  const result=cleanLyrics(data);
  assert.equal(result.credits.length,credits.length);
  assert.deepEqual(result.lines,[data.lines[0],...data.lines.slice(credits.length+1)]);
  assert.deepEqual(result.lyricStructure.sourceRows,result.lines);
  assert.deepEqual(cleanLyrics(result),result);
  assert.deepEqual(cleanLyrics({lines:rows(['和声：一起唱(SBMS)','和声：郑楠(SBMS)'])}).lines,rows(['和声：一起唱(SBMS)','和声：郑楠(SBMS)']));
});

test('exact recording headings and rights notices leave performed speech and timing intact',()=>{
  const data={source:'netease',lines:rows(['一起唱 (Live) - 练习歌手','本作品声明，著作权归权利人所有，权利保留','开场','我说：一起唱','一起唱'])};
  const result=cleanLyrics(data,{title:'一起唱 (Live)',artist:'练习歌手'});
  assert.deepEqual(result.lines,data.lines.slice(2));assert.deepEqual(result.lyricStructure.sourceRows,data.lines.slice(2));
  assert.deepEqual(result.credits.map(c=>c.role),['Recording']);
  assert.deepEqual(cleanLyrics(result,{title:'一起唱 (Live)',artist:'练习歌手'}),result);
});

test('an opening heading may carry a soundtrack description the song title omits, or the other way round',()=>{
  // QQ 733614578: the sheet heads 石楠小札 with its full Spotify-style title;
  // the unlisted roles after it are an edge credit block once it is consumed.
  const sheet=['石楠小札 (《玉簟秋》电视剧燃心守护曲) - 丞磊','弦乐监棚：李朋','监唱：刘靖','浮云的希冀飘得太远','下一句'];
  const data={source:'qq',lines:rows(sheet)};
  const result=cleanLyrics(data,{title:'石楠小札',artist:'丞磊'});
  assert.deepEqual(result.lines,data.lines.slice(3));
  assert.deepEqual(result.credits.map(c=>c.original),sheet.slice(0,3));assert.equal(result.credits[0].role,'Recording');
  assert.deepEqual(cleanLyrics(result,{title:'石楠小札',artist:'丞磊'}),result);
  // A bare heading under a described title (bracket or dash), the medium on
  // the other side of the work, artist first, and 借名入局's two theme roles.
  for(const [heading,title] of [['石楠小札 - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],['石楠小札 - 丞磊','石楠小札 - 電視劇《玉簟秋》主題曲'],['歪门的哲理 (电视剧《早春晴朗》故事曲) - 未必','歪门的哲理 (《早春晴朗》电视剧故事曲)'],
    ['丞磊 - 石楠小札 (《玉簟秋》电视剧燃心守护曲)','石楠小札'],['借名入局 (《嫁金钗》电视剧娆黛·主题曲/片头曲) - 刘宇宁','借名入局'],
    // QQ's 美丽的神话 heading: a contributor side of names with a romanized name.
    ['美丽的神话 (《神话》电影主题曲) - 孙楠 (Sun nan)/韩红','美丽的神话'],
    // The medium after a work's role is that work's: the same film.
    ['石楠小札 (《玉簟秋》电影主题曲) - 丞磊','石楠小札 (《玉簟秋》主题曲 - 电影)']]) {
    const input={source:'qq',lines:rows([heading,'浮云的希冀飘得太远'])};
    const artists=heading.includes('丞磊')?['丞磊']:heading.includes('刘宇宁')?['刘宇宁']:heading.includes('孙楠')?['孙楠','韩红']:['未必'];
    assert.deepEqual(cleanLyrics(input,{title,artist:artists.join(' & '),artists}).lines,input.lines.slice(1),heading);
  }
  // Versions, renditions and other titles stay distinct, and a sung first line
  // stays: only a recognized description is set aside.
  for(const [heading,title] of [['石楠小札 (Live) - 丞磊','石楠小札'],['石楠小札 (《玉簟秋》电视剧伴奏曲) - 丞磊','石楠小札'],['石楠小札 (伴奏) - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],
    ['另一首 (《玉簟秋》电视剧燃心守护曲) - 丞磊','石楠小札'],['我的石楠小札 (《玉簟秋》电视剧燃心守护曲) - 丞磊','石楠小札'],['石楠小札 (《玉簟秋》电视剧燃心守护曲)','石楠小札'],
    // Another work, or a language or arrangement named with the theme role.
    ['石楠小札 (《别的作品》电视剧主题曲) - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],['石楠小札 (粤语主题曲) - 丞磊','石楠小札'],
    ['石楠小札 (《玉簟秋》电视剧主题曲 钢琴版) - 丞磊','石楠小札'],['石楠小札 - 电视剧《别的作品》主题曲 - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],
    // A described title's bare heading needs a contributor side of names alone.
    ['石楠小札 - 粤语主题曲 - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],['石楠小札 - 钢琴版 - 丞磊','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],
    ['石楠小札 - 丞磊 (伴奏)','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],['石楠小札 - 丞磊 (Live)','石楠小札 (《玉簟秋》电视剧燃心守护曲)'],
    // Sol's round-7 probes: a qualifier outside the closed list (another
    // arrangement or recording) keeps the heading for the plain song.
    ['石楠小札 (《玉簟秋》电视剧重編故事曲) - 丞磊','石楠小札'],['石楠小札 (《玉簟秋》电视剧另錄故事曲) - 丞磊','石楠小札'],['石楠小札 (《玉簟秋》电视剧重编主题曲) - 丞磊','石楠小札'],
    // Sol's round-8 probes: another edition in a Latin description, a
    // re-recording named with a theme role, and the series heading of a song
    // whose work is described as a film after its role.
    ['石楠小札 (From "玉簟秋" - TV Size) - 丞磊','石楠小札 (《玉簟秋》电视剧故事曲)'],['石楠小札 (《玉簟秋》电视剧重新灌錄主題曲) - 丞磊','石楠小札 (《玉簟秋》电视剧故事曲)'],
    ['石楠小札 (《玉簟秋》电视剧主题曲) - 丞磊','石楠小札 (《玉簟秋》主题曲 - 电影)'],
    // Sol's round-9 probes: Han and hyphenated edition wording in a Latin
    // description, and the series heading of a Latin work described as a film
    // before a separate series role.
    ['石楠小札 (From "玉簟秋" 重新灌錄主題曲) - 丞磊','石楠小札 (《玉簟秋》电视剧故事曲)'],['石楠小札 (From "玉簟秋" - TV-Size) - 丞磊','石楠小札 (《玉簟秋》电视剧故事曲)'],
    ['石楠小札 (《玉簟秋》电视剧插曲) - 丞磊','石楠小札 (From "玉簟秋" the Film | 电视剧插曲)'],
    // Sol's round-10 probes: an edition word written with an en dash, and a
    // TV special's heading for the film theme.
    ['石楠小札 (From "玉簟秋" - TV–Size) - 丞磊','石楠小札 (From the Motion Picture "玉簟秋")'],['石楠小札 (From "玉簟秋" Re–Recording) - 丞磊','石楠小札 (From the Motion Picture "玉簟秋")'],
    ['石楠小札 (From the TV Special "玉簟秋") - 丞磊','石楠小札 (From the Motion Picture "玉簟秋")']]) {
    const input={source:'qq',lines:rows([heading,'浮云的希冀飘得太远'])};
    assert.deepEqual(cleanLyrics(input,{title,artist:'丞磊'}).lines,input.lines,heading);
  }
});

test('an opening heading may name an edition title by its plain name beside the song\'s own credited names',()=>{
  // QQ 724608106 heads 一剪梅 (重制版) with `一剪梅 - 费玉清`, then its credits.
  const sheet=['一剪梅 - 费玉清','词：娃娃','曲：陈信义（陈怡）','真情像草原广阔','下一句'];
  const data={source:'qq',lines:rows(sheet)};
  const options={title:'一剪梅 (重制版)',artist:'费玉清',artists:['费玉清']};
  const result=cleanLyrics(data,options);
  assert.deepEqual(result.lines,data.lines.slice(3));
  assert.deepEqual(result.credits.map(c=>c.original),sheet.slice(0,3));assert.equal(result.credits[0].role,'Recording');
  assert.deepEqual(cleanLyrics(result,options),result);
  // Bracket or dash, Simplified or Traditional, Latin editions, artist first.
  for(const [heading,title] of [['一剪梅 - 费玉清','一剪梅 - 重制版'],['一剪梅 - 费玉清','一剪梅 (重製版)'],['一剪梅 - 费玉清','一剪梅 (Live)'],
    ['一剪梅 - 费玉清','一剪梅 - 2011 Remaster'],['一剪梅 - 费玉清','一剪梅 (现场版)'],['费玉清 - 一剪梅','一剪梅 (重制版)']]) {
    const input={source:'qq',lines:rows([heading,'真情像草原广阔'])};
    assert.deepEqual(cleanLyrics(input,{...options,title}).lines,input.lines.slice(1),`${heading} | ${title}`);
  }
  // The plain name needs the song's own credited names on the other side; any
  // other wording, another edition or a bare title stays a lyric line.
  for(const [heading,title] of [['一剪梅 - 另一人','一剪梅 (重制版)'],['一剪梅','一剪梅 (重制版)'],['一剪梅 - 费玉清 (伴奏)','一剪梅 (重制版)'],
    ['一剪梅 (Live) - 费玉清','一剪梅 (重制版)'],['一剪梅 - 费玉清','一剪梅 (钢琴版)'],['一剪梅 - 费玉清','一剪梅 (重编版)'],['一剪寒梅 - 费玉清','一剪梅 (重制版)'],
    ['一剪梅 - 费玉清','一剪梅 (重制版) (伴奏)'],
    // Sol's round-1 probe: a bracket closed by another kind is no annotation.
    ['一剪梅 - 费玉清','一剪梅 (Live]'],['一剪梅 - 费玉清','一剪梅 【重制版)']]) {
    const input={source:'qq',lines:rows([heading,'真情像草原广阔'])};
    assert.deepEqual(cleanLyrics(input,{...options,title}).lines,input.lines,`${heading} | ${title}`);
  }
});

test('TOP source formatting removes all 18 credits and 12 cues while retaining 37 ordered vocals',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/lyric-annotations-top.json',import.meta.url)));
  const result=cleanLyrics({lines:fixture.lines},{artist:fixture.artist,duration:fixture.duration});
  assert.deepEqual(result.lines,fixture.expectedVocalSourceIndices.map(i=>fixture.lines[i]));
  assert.equal(result.lines.length,37);
  assert.equal(result.credits.length,18);
  assert.equal(result.lyricStructure.annotations.filter(a=>a.kind==='performer_cue').length,12);
  assert.ok(!result.lyricStructure.sourceRows.some(r=>result.credits.some(c=>c.original===r.text)));
});

test('bilingual role grammar consumes the complete label without changing sung text',()=>{
  const data={lines:rows(['編曲 Arrangement：Example','Recording Engineer（录音师）：Example',
    '混音/母带处理工作室Mixing/Mastering Studio：Example','人声编辑Vocal Editing：Example',
    '统筹：Example','出品人：Example','开场','编曲Anything：保留','我说：别走','凌晨3:30','(oh yeah)'])};
  const result=cleanLyrics(data);
  assert.deepEqual(result.lines,data.lines.slice(6));
  assert.equal(result.credits.length,6);
  assert.deepEqual(result.lyricStructure.sourceRows,data.lines.slice(6));
});
test('standalone member and combined labels become hidden turns without moving vocal timestamps',()=>{
  const data={lines:rows(['编曲Arrangement：Example','合：','第一句测试歌词','张极Jeremy：',
    '第二句测试歌词','[张泽禹Zack/左航LEFT]','第三句测试歌词','合：','第一句测试歌词'])};
  const result=cleanLyrics(data,top),s=result.lyricStructure;
  assert.deepEqual(result.lines,[data.lines[2],data.lines[4],data.lines[6],data.lines[8]]);
  assert.deepEqual(s.occurrences.map(o=>o.sourceIndex),[1,3,5,7]);
  assert.deepEqual(s.occurrences.map(o=>o.startsTurn),[true,true,true,true]);
  assert.deepEqual(s.speakers.map(x=>x.displayName),['All','张极','张泽禹 / 左航']);
  assert.equal(s.version,LYRIC_NORMALIZATION_VERSION);
  assert.deepEqual(cleanLyrics(result,top),result);
});
test('inline prefixes preserve the words and source mapping across subsequent cleanup',()=>{
  const data={lines:[{text:'  張極Jeremy：  我说：别走  ',timestamp:9},{text:'朱志鑫22X：张极Jeremy：这是引用',timestamp:20},
    {text:'【张泽禹Zack】：我说：别走',timestamp:23}]};
  const result=cleanLyrics(data,top);
  assert.deepEqual(result.lines.map(l=>l.text),['我说：别走','张极Jeremy：这是引用','我说：别走']);
  for(const o of result.lyricStructure.occurrences) assert.equal(o.sourceText.slice(o.sourcePrefix.length).trim(),o.lyricText);
  assert.deepEqual(cleanLyrics(result,top),result);
});
test('unknown and partial identities, colon punctuation and ordinary brackets survive',()=>{
  const data={lines:rows(['我说：','别走','合：一起唱','[oh yeah]','张极Jeremy/陌生人：保留','未知：保留','Chorus: love / hope','落幕'])};
  assert.deepEqual(cleanLyrics(data,top).lines,data.lines.map(line=>({...line,text:line.text.replace(/^(?:合：|Chorus: )/u,'')})));
  const other={lines:rows(['张极Jeremy：','合：','实际歌词'])};
  assert.deepEqual(cleanLyrics(other,{artist:'Another band'}).lines,[other.lines[0],other.lines[2]]);
});
test('a generic cue preserves sung chorus words',()=>{
  const data={lines:rows(['张极Jeremy：第一句','Chorus: sing this line with me','合：重复的歌词'])};
  assert.deepEqual(cleanLyrics(data,top).lines.map(l=>l.text),['第一句','sing this line with me','重复的歌词']);
});
test('provider identities and reviewed artist aliases work without inferring arbitrary names',()=>{
  const data={lines:rows(['甲：一起唱','乙：再唱一遍'])};
  const result=cleanLyrics(data,{performers:[{name:'A',aliases:['甲']},{name:'B',aliases:['乙']}]});
  assert.deepEqual(result.lines.map(l=>l.text),['一起唱','再唱一遍']);
  const legacy=cleanLyrics({lines:rows(['卢：一起唱','王：再唱一遍'])},{catalogID:'342794615'});
  assert.deepEqual(legacy.lyricStructure.speakers.map(s=>s.displayName),['Lo','Wang']);
});
test('an initial context-free pass retains source rows for a later verified artist and retiming',()=>{
  const data={lines:rows(['作词：Example','张极Jeremy：','实际歌词','实际歌词'])};
  const first=cleanLyrics(data);
  const result=cleanLyrics({...first,lines:first.lines.map(l=>({...l,timestamp:l.timestamp+2}))},top);
  assert.deepEqual(result.lines,[{...data.lines[2],timestamp:11},{...data.lines[3],timestamp:15}]);
  assert.deepEqual(result.lyricStructure.sourceRows,data.lines.slice(1));
  assert.deepEqual(result.lyricStructure.occurrences.map(o=>o.sourceIndex),[1,2]);
});

test('a stripped vocal body cannot become a credit or instrumental marker on another pass',()=>{
  const data={source:'netease',lines:rows(['张极Jeremy：Producer: keep singing','张泽禹Zack：编曲：这也是歌词','左航LEFT：Instrumental'])};
  const first=cleanLyrics(data,top),second=cleanLyrics(first,top);
  assert.deepEqual(first.lines.map(l=>l.text),['Producer: keep singing','编曲：这也是歌词','Instrumental']);
  assert.deepEqual(second,first);assert.equal(second.instrumental,false);
});
test('a later verified roster can resolve a previously unknown cue inside an active turn',()=>{
  const data={lines:rows(['张极：第一句','张泽禹Zack：第二句','落幕'])};
  const first=cleanLyrics(data,{artist:'张极'}),second=cleanLyrics(first,top);
  assert.deepEqual(second.lines.map(l=>l.text),['第一句','第二句','落幕']);
  assert.deepEqual(second.lyricStructure.occurrences.map(o=>o.speakerID),['S1','S2','S2']);
  assert.deepEqual(second,cleanLyrics(data,top));
  assert.deepEqual(cleanLyrics(second,top),second);
});

test('instrument and team credits are separate from every source array; performed speech survives',()=>{
  const credits=['原唱：歌手','Program：Example','键盘：张三','打击乐：李四','和声：张三 李四','长笛：王五',
    '萨克斯：赵六','小号：张三','长号：李四','二胡：王五','戏腔念白：歌手','制作团队：工作室','出品团队：工作室'];
  const data={source:'netease',lines:rows([...credits,'开场','我说：谢谢大家','一起唱'])};
  const result=cleanLyrics(data);
  assert.equal(result.credits.length,credits.length);
  assert.deepEqual(result.lines,data.lines.slice(credits.length));
  assert.deepEqual(result.lyricStructure.sourceRows,data.lines.slice(credits.length));
  assert.ok(result.credits.every(c=>c.role && c.contributors.length && c.source==='netease'));
  assert.deepEqual(cleanLyrics(result),result);
});
test('repeated caret translations retain alignment and provenance outside source text',()=>{
  const result=cleanLyrics({source:'lrclib',lines:rows(['作词：测试','春天来了^Spring arrives','一起唱歌^Sing together','等待明天^Await tomorrow','天空很蓝^The sky is blue'])});
  assert.deepEqual(result.lines.map(l=>l.text),['春天来了','一起唱歌','等待明天','天空很蓝']);
  assert.deepEqual(result.providerTranslation.lines.map(l=>l.sourceID),['L0001','L0002','L0003','L0004']);
  assert.equal(result.providerTranslation.lines[0].original,'春天来了^Spring arrives');
  assert.ok(!JSON.stringify(result.lyricStructure).includes('Spring'));
  assert.deepEqual(cleanLyrics(result),result);
  for(const source of [['我爱你^I love you'],['春天^Spring','一起^一起','明天^Tomorrow'],['一起 sing^Sing','明天^Tomorrow','春天^Spring']]) {
    const data={lines:rows(source)};assert.deepEqual(cleanLyrics(data).lines,data.lines);
  }
});

test('note-only provider placeholders leave vocal text, timing and source mapping intact',()=>{
  const data={source:'lrclib',lines:rows(['♪','Opening phrase','♫ ♬','Sing ♪ with me','♩\uFE0F','Second phrase','🎵 🎶'])};
  const result=cleanLyrics(data);
  assert.deepEqual(result.lines,[data.lines[1],data.lines[3],data.lines[5]]);
  assert.deepEqual(result.lyricStructure.sourceRows,result.lines);
  assert.deepEqual(result.lyricStructure.occurrences.map(o=>o.sourceIndex),[0,1,2]);
  assert.deepEqual(result.lyricStructure.occurrences.map(o=>o.sourceID),['L0001','L0002','L0003']);
  assert.equal(result.instrumental,false);
  assert.deepEqual(cleanLyrics(result),result);
  assert.equal(cleanLyrics({source:'lrclib',lines:rows(['♪','♫'])}).instrumental,false);
});


test('composed ownership and release roles remove credits without treating colon lyrics as metadata',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/production-credit-grammar.json',import.meta.url)));
  for(const credit of fixture.credits) {
    const vocal={text:'一起唱',timestamp:20,vocalTiming:{end:22,segments:[
      {text:'一起唱',start:20,end:22,utf16Start:0,utf16Length:3}]}};
    const data={source:'netease',lines:[{text:credit,timestamp:0},vocal,{text:credit,timestamp:24}]};
    const result=cleanLyrics(data,{artist:'Eason Chan'});
    assert.deepEqual(result.lines,[vocal],credit);
    assert.deepEqual(result.lyricStructure.sourceRows,[{text:vocal.text,timestamp:20}]);
    assert.equal(result.credits[0]?.original,credit);
    assert.equal(result.credits.length,1);
    assert.deepEqual(cleanLyrics(result,{artist:'Eason Chan'}),result);
    assert.equal(hasEmbeddedLyricCredits({lines:[{original:credit}]}),true);
    const performed=cleanLyrics({lines:rows([`Eason Chan：${credit}`])},{artist:'Eason Chan'});
    assert.deepEqual(performed.lines.map(line=>line.text),[credit]);
    assert.deepEqual(cleanLyrics(performed,{artist:'Eason Chan'}),performed);
    assert.equal(hasEmbeddedLyricCredits({lines:performed.lines.map(line=>({original:line.text})),
      metadata:{lyric_structure:performed.lyricStructure}}),false);
  }
  for(const text of fixture.preserved) {
    const data={lines:rows(['开场',...fixture.screenshotCredits,text,...fixture.screenshotCredits,'落幕'])};
    assert.deepEqual(cleanLyrics(data).lines,[data.lines[0],{...data.lines[fixture.screenshotCredits.length+1],text:text.replace(/^(?:合唱：|Chorus: )/u,'')},data.lines.at(-1)],text);
  }
  // A production-looking phrase can be performed after a verified singer cue.
  const data={lines:rows(['Eason Chan：词版权管理方：一起唱','Eason Chan：联合出品：慢慢听'])};
  const result=cleanLyrics(data,{artist:'Eason Chan'});
  assert.deepEqual(result.lines.map(l=>l.text),['词版权管理方：一起唱','联合出品：慢慢听']);
  assert.deepEqual(cleanLyrics(result,{artist:'Eason Chan'}),result);
  assert.equal(hasEmbeddedLyricCredits({lines:result.lines.map(l=>({original:l.text})),metadata:{lyric_structure:result.lyricStructure}}),false);
});


test('combined engineering and artwork roles corroborate a backing-vocal roster without consuming sung cues',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/production-credit-grammar.json',import.meta.url)));
  for(const credits of fixture.creditBlocks) {
    for(const texts of [[...credits,'一起唱','慢慢听'],['一起唱',...credits,'慢慢听'],['一起唱','慢慢听',...credits]]) {
      const data={source:'netease',lines:rows(texts)};const result=cleanLyrics(data);
      assert.deepEqual(result.lines,data.lines.filter(l=>['一起唱','慢慢听'].includes(l.text)));
      assert.deepEqual(result.credits.map(c=>c.original),credits);
      assert.deepEqual(cleanLyrics(result),result);
      assert.equal(hasEmbeddedLyricCredits({lines:data.lines.map(l=>({original:l.text}))}),true);
    }
    const sung={lines:rows(['开场','和声：一起唱',...credits,'我说：慢慢听','落幕'])};
    assert.deepEqual(cleanLyrics(sung).lines,[sung.lines[0],sung.lines[1],...sung.lines.slice(-2)]);
  }
});

test('mixed-script backing names and choir teams need an uninterrupted confirmed credit block',()=>{
  const vocalCredits=['和声:赫拉Hera','合唱:一寸光年团队'];
  for(const texts of [vocalCredits,['音频编辑:蔡志成',...vocalCredits],
    [...vocalCredits,'艺人统筹:YY音乐@云云、君君'],
    ['音频编辑:蔡志成',...vocalCredits,'一起唱','艺人统筹:YY音乐@云云、君君']]) {
    const data={lines:rows(['开场',...texts,'落幕'])};
    assert.deepEqual(cleanLyrics(data).lines,data.lines.filter(line=>vocalCredits.includes(line.text)||['开场','一起唱','落幕'].includes(line.text)));
  }
  const data={lines:rows(['小阿七：和声:赫拉Hera','小阿七：合唱:一寸光年团队'])};
  const result=cleanLyrics(data,{artist:'小阿七'});
  assert.deepEqual(result.lines.map(line=>line.text),vocalCredits);
  assert.deepEqual(cleanLyrics(result,{artist:'小阿七'}),result);
});


test('colon blocks at document edges use position rather than role or name dictionaries',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/production-credit-grammar.json',import.meta.url)));
  for(const example of fixture.edgeColonCases){
    const input={source:'fixture',lines:rows(example.rows)};
    const options={artist:'Eason Chan',title:'Practice'};
    const result=cleanLyrics(input,options);
    const expected=example.visible.map(i=>example.rows[i].replace(/^(?:Eason Chan：|Chorus: )/u,''));
    assert.deepEqual(result.lines.map(line=>line.text),expected,example.name);
    assert.deepEqual(result.lines.map(line=>line.timestamp),example.visible.map(i=>input.lines[i].timestamp),example.name);
    assert.deepEqual(result.credits.filter(c=>c.role!=='Recording').map(c=>c.original),example.credits.map(i=>example.rows[i]),example.name);
    assert.deepEqual(cleanLyrics(result,options),result,example.name);
    assert.equal(hasEmbeddedLyricCredits({song:{artist:{original:'Eason Chan'},title:{original:'Practice'}},lines:input.lines.map(l=>({original:l.text}))}),example.credits.length>0||example.rows.some(x=>x.startsWith('Eason Chan：')),example.name);
    assert.deepEqual(input.lines.map(line=>line.text),example.rows,example.name);
  }
});

test('a heading matched only once descriptions are set aside needs the song\'s own credited names',()=>{
 const title='Synthetic (《甲》电视剧主题曲)';
 // Sol's round-4 probe: a timed sung opening is not a heading.
 const sung={source:'qq',lines:rows(['Synthetic - 我还在等你','后来的那一句','我们正在唱歌'])};
 assert.deepEqual(cleanLyrics(sung,{title,artist:'Test',duration:120}).lines.map(line=>line.text),['Synthetic - 我还在等你','后来的那一句','我们正在唱歌']);
 // Renditions, editions, other names and further title parts stay.
 for(const heading of ['Synthetic - Test (伴奏)','Synthetic - Test (Live)','Synthetic - Test/Other','Synthetic - 粤语主题曲 - Test','Synthetic - Other'])
  assert.equal(cleanLyrics({source:'qq',lines:rows([heading,'后来的那一句'])},{title,artist:'Test'}).lines[0].text,heading,heading);
 // The song's own names (the provider's structured credits), with a romanized
 // name in brackets, go.
 for(const [heading,artists] of [['Synthetic - Test',['Test']],['Synthetic - 孙楠 (Sun nan)/韩红',['孙楠','韩红']],['Synthetic - 韩红、孙楠',['孙楠','韩红']],
  ['Synthetic - Earth, Wind & Fire',['Earth, Wind & Fire']],['Synthetic - Earth, Wind & Fire/Test',['Earth, Wind & Fire','Test']]])
  assert.equal(cleanLyrics({source:'qq',lines:rows([heading,'后来的那一句'])},{title,artist:artists.join(' & '),artists}).lines[0].text,'后来的那一句',heading);
 // Sol's round-5 probe: a whole name is never split into apparent performers.
 for(const heading of ['Synthetic - Fire','Synthetic - Earth','Synthetic - Wind & Fire'])
  assert.equal(cleanLyrics({source:'qq',lines:rows([heading,'后来的那一句'])},{title,artist:'Earth, Wind & Fire',artists:['Earth, Wind & Fire']}).lines[0].text,heading,heading);
 // Without structured credits only the whole artist label counts.
 for(const [heading,removed] of [['Synthetic - Earth, Wind & Fire',true],['Synthetic - Fire',false],['Synthetic - 孙楠 & 韩红',true],['Synthetic - 孙楠 (Sun nan)/韩红',false]]) {
  const artist=heading.includes('孙楠')?'孙楠 & 韩红':'Earth, Wind & Fire';
  assert.equal(cleanLyrics({source:'qq',lines:rows([heading,'后来的那一句'])},{title,artist}).lines[0].text,removed?'后来的那一句':heading,heading);
 }
});
test('a bracketed romanization is the name\'s pinyin, and the contributor rule holds in either order',()=>{
 const title='Synthetic (《甲》电视剧主题曲)',duet={title,artist:'孙楠 & 韩红',artists:['孙楠','韩红']};
 const first=(heading,options=duet)=>cleanLyrics({source:'qq',lines:rows([heading,'后来的那一句'])},options).lines[0].text;
 // Sol's round-6 probes: `(Uncut)` is not a romanization; the reversed
 // heading with the song's own names is a heading.
 for(const heading of ['Synthetic - 孙楠 (Uncut)/韩红','Synthetic - 孙楠 (Han Hong)/韩红','孙楠 (Uncut)/韩红 - Synthetic','我还在等你 - Synthetic','Other - Synthetic'])
  assert.equal(first(heading),heading,heading);
 for(const heading of ['Synthetic - 孙楠 (SUN NAN)/韩红','Synthetic - 孙楠 (Sunnan)/韩红 (Han Hong)','孙楠 (Sun nan)/韩红 - Synthetic','韩红、孙楠 - Synthetic','孙楠 & 韩红 - Synthetic'])
  assert.equal(first(heading),'后来的那一句',heading);
 // The surname reading counts: 单 is Shan as a surname, in either script
 // (Neon's round-7 probe: 單依純).
 assert.equal(first('Synthetic - 单依纯 (Shan Yichun)',{title,artist:'单依纯',artists:['单依纯']}),'后来的那一句');
 assert.equal(first('Synthetic - 單依純 (Shan Yichun)',{title,artist:'單依純',artists:['單依純']}),'后来的那一句');
 assert.equal(first('Synthetic - 單依純 (Dan Yichun)',{title,artist:'單依純',artists:['單依純']}),'后来的那一句');
 assert.equal(first('Synthetic - 單依純 (Other Name)',{title,artist:'單依純',artists:['單依純']}),'Synthetic - 單依純 (Other Name)');
});

test('a heading naming a cut or a style after its medium is another edition\'s, and stays',()=>{
  // Sol's round-11 probes; the medium alone is still a description.
  for(const [heading,kept] of [['Synthetic (From the Short Film "Alpha" – Director’s Cut) - Test',true],['Synthetic (《甲》主题曲 音乐剧风格) - Test',true],
    ['Synthetic (From the Short Film "Alpha" - Uncut) - Test',true],['Synthetic (剧场版动画《甲》主题曲) - Test',false],
    ['Synthetic (From the Short Film "Alpha") - Test',false],['Synthetic (音乐剧《甲》主题曲) - Test',false],
    // Sol's round-13 probes: a musical-style rendition and an excerpt.
    ['Synthetic (《甲》主题曲 音乐剧式) - Test',true],['Synthetic (《甲》主题曲 音乐剧选段) - Test',true],['Synthetic (From the Musical "Alpha" - Excerpt) - Test',true],
    // Sol's round-14 probes.
    ['Synthetic (《甲》主题曲 音乐剧 风) - Test',true],['Synthetic (《甲》主题曲 音乐剧·风) - Test',true],['Synthetic (From the Musical "Alpha" - Original Cast Recording) - Test',true],
    ['Synthetic (From the Musical "Alpha") - Test',false],
    // Sol's round-15 probes beside the ordinary film description.
    ['Synthetic (《甲》电影·感主题曲) - Test',true],['Synthetic (《甲》电视剧风主题曲) - Test',true],['Synthetic (《甲》电影主题曲) - Test',false],
    // Sol's round-16 probes.
    ['Synthetic (《甲》影集风片尾曲) - Test',true],['Synthetic (From "Alpha" TV Special 风) - Test',true],
    ['Synthetic (From the TV Series 风起陇西) - Test',false],['Synthetic (《甲》主题曲 - 电影 | 感动插曲) - Test',false],
    // Sol's and Neon's round-17 probes.
    ['Synthetic (《甲》音乐剧式的片尾曲) - Test',true],['Synthetic (《甲》音乐剧式片头主题曲) - Test',true],['Synthetic (《甲》电视剧风中文主题曲) - Test',true],
    ['Synthetic (《甲》电影风第1话片尾曲) - Test',true],['Synthetic (From the Film 风) - Test',false],
    // Sol's round-18 probes, beside the descriptions without a style.
    ['Synthetic (《甲》电视剧风片头中文主题曲) - Test',true],['Synthetic (《甲》电影感片头第1话主题曲) - Test',true],['Synthetic (From the Film – 风 "Alpha") - Test',true],
    ['Synthetic (From the Made-for-TV Movie 风) - Test',false],['Synthetic (《甲》电视剧片头中文主题曲) - Test',false],['Synthetic (《甲》电影片头第1话主题曲) - Test',false],
    // Sol's round-19 probes, beside their controls.
    ['Synthetic (《甲》电视剧风原声音乐剧主题曲) - Test',true],['Synthetic (《甲》电影风故事第 1 话主题曲) - Test',true],['Synthetic (《甲》主题曲 | the Film 风) - Test',true],
    ['Synthetic (From the Made‑for‑TV Movie – 风 "Alpha") - Test',true],['Synthetic (《甲》电视剧原声音乐剧主题曲) - Test',false],['Synthetic (From the Made‑for‑TV Movie 风) - Test',false],
    // Opus's and Neon's round-19 probes, beside a control.
    ['Synthetic (《甲》电视剧风原声带主题曲) - Test',true],['Synthetic (《甲》电视剧原声带主题曲) - Test',false],
    // Opus's and Sol's round-20 probes, beside a control.
    ['Synthetic (《甲》电视剧风🎵主题曲) - Test',true],['Synthetic (From the Anime—the Film 风) - Test',true],['Synthetic (From "Alpha" Film 风🎵OST) - Test',true],
    ['Synthetic (《甲》电视剧🎵主题曲) - Test',false],
    // Neon's round-20 probes, beside a control.
    ['Synthetic (From the Film Alpha— Film 风) - Test',true],['Synthetic (《甲》电视剧风影视原声带主题曲) - Test',true],['Synthetic (《甲》电视剧影视原声带主题曲) - Test',false],
    // Opus's and Neon's round-21 probes, beside their controls.
    ['Synthetic (《甲》电视剧风影视主题曲) - Test',true],['Synthetic (《甲》影视主题曲) - Test',false],
    ['Synthetic (《甲》电视剧风电视原声带主题曲) - Test',true],['Synthetic (《甲》电视原声带主题曲) - Test',false]]) {
    const input={source:'qq',lines:rows([heading,'浮云的希冀飘得太远'])};
    assert.deepEqual(cleanLyrics(input,{title:'Synthetic',artist:'Test',artists:['Test']}).lines,kept?input.lines:input.lines.slice(1),heading);
  }
});

// QQ 433696029 (云之羽, served for Spotify 4BIday5gdHWGTfALlisMZj) opens with
// 23 credit rows. `萧：丁晓逵` credits the bamboo flute's player (箫, spelled
// with the surname), and it once read as a singer cue that stopped the
// opening scan: the four unrecognized credits and the 「」 notice after it
// stayed sung. Sung rows here are authored.
const yunzhiyuHead=['云之羽 (《云之羽》影视剧主题曲) - 张杰','词：顾晓声','曲：栗锦@韶愔音乐','编曲：蔡文玺','制作人：栗锦@韶愔音乐',
  '联合制作人：张杰','琵琶：孙莹','萧：丁晓逵','弦乐：国际首席爱乐乐团','弦乐监制：李朋','配唱制作人/人声编辑：顾晓声/吴身宝@Soundhub Studios',
  '和声编写/和声：栗锦@韶愔音乐','vocal工程处理：陈聪','人声录音室：未来·福录音室 FUTURE·LIVE STUDIO','人声录音师：吴身宝@Soundhub Studios',
  '录音室：九紫天诚/BLY Studios/金田录音棚','录音师：栗锦@韶愔音乐/岳艮/Frank Li/赵水琦','混音/母带工程师：郝昕','混音室：昕声音乐工作室 s.i.n studio',
  '统筹：周智/聂新蕾','总监制：王锋','OP：韶愔音乐娱乐（北京）有限公司','音乐出品发行：韶愔音乐娱乐（北京）有限公司','「未经著作权人许可 不得翻唱 翻录或使用」'];
test('an opening credit block takes a one-letter instrument credit that no singer evidence vouches for',()=>{
  const context={title:'云之羽 (《云之羽》影视剧主题曲)',artist:'张杰',artists:['张杰']};
  const data={source:'qq',lines:rows([...yunzhiyuHead,'一起唱','慢慢听','一起唱'])};
  const result=cleanLyrics(data,context);
  assert.deepEqual(result.lines.map(line=>line.text),['一起唱','慢慢听','一起唱']);
  assert.deepEqual(result.lines.map(line=>line.timestamp),data.lines.slice(-3).map(line=>line.timestamp));
  assert.deepEqual(result.lyricStructure.speakers,[]);
  assert.deepEqual(result.lyricStructure.annotations,[]);
  assert.ok(result.credits.some(c=>c.role==='萧'&&c.contributors.join()==='丁晓逵'));
  assert.equal(result.credits.length,yunzhiyuHead.length-1);
  assert.deepEqual(cleanLyrics(result,context),result);
  assert.equal(hasEmbeddedLyricCredits({lines:data.lines.map(line=>({original:line.text}))},context),true);
  assert.equal(hasEmbeddedLyricCredits({lines:result.lines.map(line=>({original:line.text})),song_details:{credits:result.credits},
    metadata:{lyric_structure:result.lyricStructure}},context),false);
});
test('the stored 云之羽 document that kept the misread cue asks for a refresh',()=>{
  // Production document 1e32d9cb… as stored on 2026-12-11: the cue's body is
  // a canonical performed row, so only the rows behind it can show the damage.
  const head=['萧：丁晓逵','和声编写/和声：栗锦@韶愔音乐','vocal工程处理：陈聪','总监制：王锋','音乐出品发行：韶愔音乐娱乐（北京）有限公司',
    '「未经著作权人许可 不得翻唱 翻录或使用」','一起唱','慢慢听'];
  const sourceRows=head.map((text,i)=>({text,timestamp:i*4+1}));
  const structure={version:LYRIC_NORMALIZATION_VERSION,speakers:[{id:'S1',displayName:'萧',sourceLabel:'萧'}],sourceRows,
    annotations:[{kind:'performer_cue',speakerID:'S1',sourceIndex:0,sourceLabel:'萧'}],
    occurrences:head.map((text,i)=>({sourceID:`L${String(i+1).padStart(4,'0')}`,sourceIndex:i,sourceText:text,
      lyricText:i?text:'丁晓逵',sourcePrefix:i?'':'萧：',speakerID:'S1',startsTurn:i===0}))};
  const lines=structure.occurrences.map(o=>({original:o.lyricText}));
  assert.equal(hasEmbeddedLyricCredits({lines,metadata:{lyric_structure:structure},
    song:{title:{original:'云之羽'},artist:{original:'张杰'}}}),true);
});
