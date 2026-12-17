// Provider recordings are published in this repository, so performed lyric
// text is permuted before a cassette is written (scripts/lib/lyric-redaction.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {redactInteractions,assertRecordingRedacted,UnredactableResponse} from '../../scripts/lib/lyric-redaction.mjs';
import {decryptQRC,encryptQRC} from '../../api/utils/vendor/qq-qrc-codec.js';
import {decodeKRC} from '../../api/utils/kugou-krc.js';

const KEY=Buffer.alloc(32,7);
const request={recording:{metadata:{title:'测试之歌',artists:['歌手甲']}}};
const json=(url,body)=>({method:'GET',url,status:200,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const bodyOf=entry=>JSON.parse(entry.body);
const markup=sheet=>sheet.replace(/\[[^\]]*\]|\(\d+,\d+(?:,-?\d+)?\)|<\d+,\d+(?:,-?\d+)?>/g,m=>`{${m}}`).replace(/[^{}]+(?=\{|$)/g,'');
const han=text=>[...new Set([...text].filter(c=>/\p{Script=Han}/u.test(c)))].sort().join('');

const LRC='[00:00.00]作词 : 词人乙\n[00:10.00]春风吹过我的窗前\n[00:15.00]测试之歌 唱给你听\n[00:20.00]春风吹过我的窗前';
const YRC='{"t":0,"c":[{"tx":"作曲: "},{"tx":"曲人丙"}]}\n[10000,2000](10000,500,0)春(10500,500,0)风(11000,500,0)吹(11500,500,0)过';

test('NetEase sheets keep timing, rows, repetition, credits and sung metadata; the words change',()=>{
 const [out]=redactInteractions([json('https://netease.example.vercel.app/lyric/new?id=1',{lrc:{lyric:LRC},yrc:{lyric:YRC},code:200})],{request,key:KEY});
 const {lrc:{lyric:lrc},yrc:{lyric:yrc}}=bodyOf(out);
 assert.equal(markup(lrc),markup(LRC),'timing markup is unchanged');
 assert.equal(markup(yrc),markup(YRC));
 const rows=lrc.split('\n');
 assert.equal(rows.length,4);
 assert.equal(rows[0],'[00:00.00]作词 : 词人乙','credit rows stay verbatim');
 assert.ok(rows[2].includes('测试之歌'),'a title sung in the lyrics stays, so title evidence still works');
 assert.notEqual(rows[1],'[00:10.00]春风吹过我的窗前','performed text is permuted');
 assert.equal(rows[1].slice(10),rows[3].slice(10),'a repeated line stays repeated');
 assert.equal(han(lrc),han(LRC),'characters map within the recording\'s own set, so script and dialect evidence hold');
 assert.equal(yrc.split('\n')[0],YRC.split('\n')[0],'NetEase JSON credit rows stay verbatim');
 // The same text maps the same way across sheets of one recording.
 assert.equal(yrc.split('\n')[1].replace(/\[[^\]]*\]|\([^)]*\)/g,''),rows[1].slice(10,14));
});

test('a traditional sheet and a simplified sheet of one recording still agree once simplified',async()=>{
 // Spotify 7qvKev82EYzkOsqJgvM4ea: LRCLIB is traditional and QQ simplified. Permuting 為 and 为
 // separately made the replay reject QQ's words, which production accepts.
 const {normalizeRecordingText}=await import('../../api/utils/recording-match.js');
 const trad='[00:17.00]為你我用了半年的積蓄\n[00:23.00]飄洋過海的來看你',simp='[00:17.00]为你我用了半年的积蓄\n[00:23.00]漂洋过海的来看你';
 const sheet=(id,text)=>json('https://lrclib.net/api/get?id='+id,{id,trackName:'Night',artistName:'Band',syncedLyrics:text});
 const [a,b]=redactInteractions([sheet(1,trad),sheet(2,simp)],{request,key:KEY}).map(e=>bodyOf(e).syncedLyrics);
 const words=text=>text.split('\n').map(row=>normalizeRecordingText(row.slice(10)));
 assert.notEqual(a,trad);assert.notEqual(b,simp);
 assert.deepEqual(words(trad).map((row,i)=>[...row].filter((c,j)=>c!==words(simp)[i][j]).length),[0,1],'one spelling difference');
 assert.deepEqual(words(a).map((row,i)=>[...row].filter((c,j)=>c!==words(b)[i][j]).length),[0,1],'the same comparison after redaction');
 assert.equal(markup(a),markup(trad));
 assert.ok([...a].some(c=>/\p{Script=Han}/u.test(c)&&normalizeRecordingText(c)!==c),'a traditional sheet stays traditional');
});
test('LRCLIB synced and plain lyrics permute Latin words consistently and keep word lengths',()=>{
 const synced='[00:01.00] Hello darling, hold me\n[00:02.00] Hello darling';
 const [out]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'Night',artistName:'Band',syncedLyrics:synced,plainLyrics:'Hello darling, hold me\nHello darling'})],{request,key:KEY});
 const body=bodyOf(out);
 assert.notEqual(body.syncedLyrics,synced);
 assert.equal(body.syncedLyrics.replace(/[A-Za-z]/g,'x'),synced.replace(/[A-Za-z]/g,'x'),'word boundaries and lengths hold');
 assert.equal(body.plainLyrics.split('\n')[1],body.syncedLyrics.split('\n')[1].slice(11));
 assert.equal(body.trackName,'Night','metadata is untouched');
});

test('Cyrillic swaps whole words within its own alphabet, so language statistics hold',()=>{
 const synced='[00:01.00] Седая ночь, дай ответ\n[00:05.00] Седая ночь, тихо спит';
 const [out]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'Night',syncedLyrics:synced})],{request,key:KEY});
 const words=text=>text.split('\n').flatMap(row=>row.slice(11).match(/\p{L}+/gu)).map(w=>w.toLowerCase()).sort();
 const redacted=bodyOf(out).syncedLyrics;
 assert.notEqual(redacted,synced);
 // Words swap within same-length buckets; a word alone in its bucket becomes a pseudo-word.
 assert.equal(redacted.replace(/\p{L}/gu,'x'),synced.replace(/\p{L}/gu,'x'),'word boundaries and lengths hold');
 assert.ok(words(redacted).filter(word=>words(synced).includes(word)).length>=7,'the recording\'s own words, reordered');
 assert.match(redacted,/^\[00:01\.00\] [\p{Script=Cyrillic}]+ [\p{Script=Cyrillic}]+, [\p{Script=Cyrillic}]+ [\p{Script=Cyrillic}]+\n/u);
});

test('QQ QRC sheets are decrypted, permuted and re-encrypted',()=>{
 const qrc='<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[ti:测试之歌]\n[1000,1600]春(1000,400)天(1400,400)的(1800,400)花(2200,400)\n[3000,1600]开(3000,400)在(3400,400)山(3800,400)上(4200,400)\n"/></LyricInfo></QrcInfos>';
 assert.equal(decryptQRC(encryptQRC(qrc)),qrc,'the codec round-trips');
 const [out]=redactInteractions([json('https://c.y.qq.com/lyric?id=1',{lyric:encryptQRC(qrc),code:0})],{request,key:KEY});
 const plain=decryptQRC(bodyOf(out).lyric);
 assert.ok(plain.includes('[ti:测试之歌]')&&plain.includes('[1000,1600]'));
 assert.notEqual(plain,qrc);
 assert.equal(markup(plain),markup(qrc));
});

test('Kugou KRC content is decoded, permuted and re-encoded',()=>{
 const codec=Buffer.from([64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105]);
 const krc='[ar:歌手甲]\n[1000,900]<0,300,0>春<300,300,0>风<600,300,0>吹';
 const compressed=deflateSync(Buffer.from(krc,'utf8'));
 const content=Buffer.concat([Buffer.from('krc1'),Buffer.from(compressed.map((b,i)=>b^codec[i%16]))]).toString('base64');
 assert.equal(decodeKRC(content),krc);
 const [out]=redactInteractions([json('https://lyrics.kugou.com/download?id=1',{content,fmt:'krc'})],{request,key:KEY});
 const redacted=decodeKRC(bodyOf(out).content);
 assert.equal(markup(redacted),markup(krc));
 assert.notEqual(redacted,krc);
 assert.ok(redacted.startsWith('[ar:歌手甲]'));
});

test('LRCLIB lyricsfile, an unread YAML copy of the sheet with word timing, is dropped',()=>{
 const synced='[00:00.22] 飛翔いたら 戻らないと言って\n[00:06.62] 目指したのは 蒼い 蒼い あの空';
 const lyricsfile="lines:\n- text: 飛翔いたら 戻らないと言って\n  start_ms: 220\n  words:\n  - text: '飛翔いたら '\n- text: 目指したのは 蒼い 蒼い あの空\n";
 const [out]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'ブルーバード',syncedLyrics:synced,lyricsfile})],{request,key:KEY});
 assert.equal(Object.hasOwn(bodyOf(out),'lyricsfile'),false);
 assert.ok(!out.body.includes('戻らないと言って')&&!out.body.includes('目指したのは'),'no original row survives');
});

test('performed text in a field with no rule refuses the whole recording',()=>{
 const synced='[00:01.00]春风吹过我的窗前\n[00:05.00]花开在山上等你';
 // A provider adds a field holding the same rows, here inside base64.
 const copy=Buffer.from('花开在山上等你','utf8').toString('base64');
 for(const extra of [{wordLyrics:'春风吹过 我的窗前'},{copy}])
  assert.throws(()=>redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,syncedLyrics:synced,...extra})],{request,key:KEY}),UnredactableResponse);
 // Short rows, and rows a rule leaves verbatim (credits, sung metadata), are not secrets.
 const [out]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'测试之歌',syncedLyrics:'[00:01.00]测试之歌\n[00:02.00]春风\n[00:03.00]春风吹过我的窗前',name:'春风'})],{request,key:KEY});
 assert.equal(bodyOf(out).name,'春风');
 // A title or alias that quotes a row is public metadata, not a copy of the sheet.
 const search=json('https://netease.example.vercel.app/search?keywords=x',{result:{songs:[{name:'小歌（春风吹过我的窗前）',alias:['花开在山上等你']}]}});
 assert.doesNotThrow(()=>redactInteractions([search,json('https://netease.example.vercel.app/lyric/new?id=1',{lrc:{lyric:synced}})],{request,key:KEY}));
 // The same rows under another field name are refused.
 const snippet=json('https://netease.example.vercel.app/search?keywords=x',{result:{songs:[{lyrics:['花开在山上等你']}]}});
 assert.throws(()=>redactInteractions([snippet,json('https://netease.example.vercel.app/lyric/new?id=1',{lrc:{lyric:synced}})],{request,key:KEY}),UnredactableResponse);
});

test('QQ song detail intro, editorial prose that quotes lines, is dropped',()=>{
 const detail={code:0,details:{data:{track_info:{id:1,name:'测试之歌'},info:{lan:{title:'歌曲语种',content:[{value:'国语'}]},intro:{title:'歌曲简介',content:[{value:'歌里唱道：春风吹过我的窗前'}]}}}}};
 const sheet=json('https://c.y.qq.com/lyric?id=1',{lyric:encryptQRC('[1000,1600]春(1000,400)风(1400,400)吹(1800,400)过(2200,400)我(2600,400)的(3000,400)窗(3400,400)前(3800,400)\n[5000,800]花(5000,400)开(5400,400)\n'),code:0});
 const [out]=redactInteractions([json('https://u.y.qq.com/cgi-bin/musicu.fcg',detail),sheet],{request,key:KEY});
 const info=bodyOf(out).details.data.info;
 assert.equal(Object.hasOwn(info,'intro'),false);
 assert.equal(info.lan.content[0].value,'国语','the language label the backend reads stays');
});

test('a one-word row is not a secret: word swaps can produce it by chance',()=>{
 const synced='[00:01.00]Anymore\n[00:02.00]Hold me tight tonight\n[00:03.00]Nothing more tonight';
 const lrclib=extra=>json('https://lrclib.net/api/get?id=1',{id:1,syncedLyrics:synced,...extra});
 assert.doesNotThrow(()=>redactInteractions([lrclib({note:'Anymore'})],{request,key:KEY}));
 assert.throws(()=>redactInteractions([lrclib({note:'Hold me tight tonight'})],{request,key:KEY}),UnredactableResponse);
});

test('a response from a host with no redaction rule is refused, not stored',()=>{
 assert.throws(()=>redactInteractions([json('https://new-lyrics.example/api?id=1',{lyrics:'春风'})],{request,key:KEY}),UnredactableResponse);
 assert.throws(()=>redactInteractions([{method:'GET',url:'https://lrclib.net/api/get?id=1',status:200,headers:{},body:'<html>春风</html>'}],{request,key:KEY}),UnredactableResponse);
});

test('metadata-only hosts pass through unchanged',()=>{
 const entry=json('https://musicbrainz.org/ws/2/url?resource=x',{relations:[{artist:{name:'歌手甲'}}]});
 assert.deepEqual(redactInteractions([entry],{request,key:KEY}),[entry]);
});

test('QQ search previews and NetEase artist prose, which the backend never reads, are dropped',()=>{
 const search=json('https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=x',{code:0,data:{keyword:'歌手甲 测试之歌',song:{list:[
  {songid:1,songname:'另一首歌',songname_hilight:'另一首歌',lyric:'夜里的风吹散了你的名字',lyric_hilight:'夜里的风吹散了你的<em>名字</em>',format:'5:歌手甲;'}]}}});
 const artist=json('https://netease.example.vercel.app/artist/detail?id=9',{code:200,data:{artist:{id:9,name:'歌手甲',alias:['甲'],briefDesc:'歌手甲最有名的一句是夜里的风吹散了你的名字'},user:{nickname:'歌手甲',signature:'夜里的风吹散了你的名字'}}});
 const [qq,netease]=redactInteractions([search,artist],{request,key:KEY});
 const item=bodyOf(qq).data.song.list[0];
 assert.deepEqual([Object.hasOwn(item,'lyric'),Object.hasOwn(item,'lyric_hilight'),item.songname,item.format],[false,false,'另一首歌','5:歌手甲;']);
 const profile=bodyOf(netease).data;
 assert.deepEqual([Object.hasOwn(profile.artist,'briefDesc'),Object.hasOwn(profile.user,'signature'),profile.artist.name,profile.artist.alias],[false,false,'歌手甲',['甲']]);
});

test('text in a field nobody reviewed refuses the recording, even with no sheet to compare',()=>{
 const kugou=extra=>json('https://lyrics.kugou.com/search?keyword=x',{status:200,keyword:'歌手甲 - 测试之歌',candidates:[{id:'1',accesskey:'A1B2C3D4E5F6',song:'测试之歌',singer:'歌手甲',product_from:'官方推荐歌词',...extra}]});
 assert.doesNotThrow(()=>redactInteractions([kugou({})],{request,key:KEY}));
 assert.throws(()=>redactInteractions([kugou({preview:'夜里的风吹散了你的名字'})],{request,key:KEY}),/unreviewed text in \$\.candidates\[\]\.preview of a lyrics\.kugou\.com response/);
 assert.throws(()=>redactInteractions([kugou({preview:'hold me tight tonight'})],{request,key:KEY}),UnredactableResponse);
});

test('Kugou content that is not a sheet, and encoded prose in any field, is reviewed text',()=>{
 const download=content=>json('https://lyrics.kugou.com/download?id=1',{status:200,fmt:'lrc',content});
 assert.doesNotThrow(()=>redactInteractions([download(Buffer.from('[00:01.00]春风吹过我的窗前','utf8').toString('base64'))],{request,key:KEY}));
 assert.throws(()=>redactInteractions([download('夜里的风吹散了你的名字')],{request,key:KEY}),/unreviewed text in \$\.content of a lyrics\.kugou\.com response/);
 const encoded=Buffer.from('夜里的风吹散了你的名字','utf8').toString('base64');
 assert.throws(()=>redactInteractions([json('https://lyrics.kugou.com/search?keyword=x',{status:200,candidates:[{id:'1',extra:encoded}]})],{request,key:KEY}),
  /unreviewed text in \$\.candidates\[\]\.extra/);
});

test('a stored recording is checked against the current rules',()=>{
 const netease=extra=>json('https://netease.example.vercel.app/artists?id=1',{code:200,artist:{id:1,name:'歌手甲',...extra}});
 const stored=redactInteractions([netease({briefDesc:'马来西亚籍华裔歌手，出道多年'})],{request,key:KEY});
 assert.doesNotThrow(()=>assertRecordingRedacted(stored));
 assert.throws(()=>assertRecordingRedacted([netease({briefDesc:'马来西亚籍华裔歌手，出道多年'})]),/\$\.artist\.briefDesc of a netease\.example\.vercel\.app response is a field the redaction rules drop/);
 assert.throws(()=>assertRecordingRedacted([netease({motto:'马来西亚籍华裔歌手'})]),/unreviewed text in \$\.artist\.motto/);
});

test('lyric text cannot hide in a name-like field, an error page, brackets or a JSON row',()=>{
 const line='夜里的风吹散了你的名字';
 // A field merely named like a name is not one of the reviewed name paths.
 assert.throws(()=>redactInteractions([json('https://netease.example.vercel.app/artists?id=1',{code:200,data:{artist:{id:1,name:'歌手甲',artistQuote:line}}})],{request,key:KEY}),
  /unreviewed text in \$\.data\.artist\.artistQuote/);
 // An error page keeps its status and timing, not its body.
 const [page]=redactInteractions([{method:'GET',url:'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=x',status:500,headers:{'content-type':'text/html'},body:`<p>${line}</p>`}],{request,key:KEY});
 assert.deepEqual([page.status,page.body],[500,'']);
 // Bracketed text after a timestamp is performed text, not markup.
 const synced=`[00:10.00][${line}]\n[00:15.00]春风吹过我的窗前`;
 const [lrclib]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'Night',artistName:'Band',syncedLyrics:synced})],{request,key:KEY});
 const row=bodyOf(lrclib).syncedLyrics.split('\n')[0];
 assert.ok(row.startsWith('[00:10.00]['));assert.ok(!row.includes(line));
 // A NetEase JSON row keeps its structure and credits; its other text is performed text.
 const yrc=`{"t":0,"c":[{"tx":"作曲: "},{"tx":"曲人丙"}]}\n{"t":5000,"c":[{"tx":"${line}"}]}`;
 const [netease]=redactInteractions([json('https://netease.example.vercel.app/lyric/new?id=1',{yrc:{lyric:yrc},code:200})],{request,key:KEY});
 const rows=bodyOf(netease).yrc.lyric.split('\n');
 assert.equal(rows[0],yrc.split('\n')[0]);
 assert.equal(JSON.parse(rows[1]).t,5000);assert.ok(!rows[1].includes(line));
});

test('JSON rows of another shape, free-text tags and unreadable KRC headers carry no text through',()=>{
 const line='夜里的风吹散了你的名字';
 const kept=(sheet,host='https://netease.example.vercel.app/lyric/new?id=1')=>{
  const [out]=redactInteractions([json(host,{yrc:{lyric:sheet},code:200})],{request,key:KEY});return bodyOf(out).yrc.lyric;};
 assert.ok(!kept(`{"t": 5000, "c": [{"tx": "${line}"}]}`).includes(line),'a spaced JSON row is all text');
 assert.ok(!kept(`{"t":5000,"c":[{"tx":"x","or":"${line}"}]}`).includes(line),'text under another key is all text');
 // An escape makes the raw row differ from the text it decodes to, so an
 // escaped row is all text: neither the escape nor the rest of the line survives.
 for(const row of [`{"t":5000,"c":[{"tx":"\\u591c${line.slice(1)}"}]}`,`{"t":5000,"c":[{"tx":"\\"${line}"}]}`]) {
  const out=kept(row);
  assert.ok(!out.includes(line.slice(1))&&!out.includes('u591c'),`an escaped JSON row is all text: ${out}`);
 }
 // Free-text tags are text; the song-name headers and IDs stay.
 const synced=`[ti:测试之歌]\n[#:${line}]\n[by:${line}]\n[offset:0]\n[00:10.00]春风吹过我的窗前`;
 const [lrclib]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'Night',artistName:'Band',syncedLyrics:synced})],{request,key:KEY});
 const rows=bodyOf(lrclib).syncedLyrics.split('\n');
 assert.equal(rows[0],'[ti:测试之歌]');assert.equal(rows[3],'[offset:0]');
 assert.ok(rows[1].startsWith('[#:')&&!rows[1].includes(line));assert.ok(rows[2].startsWith('[by:')&&!rows[2].includes(line));
 // A KRC language header, whatever it holds, is emptied.
 const krc=`[language:${Buffer.from(line,'utf8').toString('base64')}]\n[1000,500]<0,500,0>春`;
 const encoded=Buffer.concat([Buffer.from('krc1'),Buffer.from(deflateSync(Buffer.from(krc)).map((b,i)=>b^[64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105][i%16]))]).toString('base64');
 const [kugou]=redactInteractions([json('https://lyrics.kugou.com/download?id=1',{status:200,fmt:'krc',content:encoded})],{request,key:KEY});
 assert.equal(decodeKRC(bodyOf(kugou).content).split('\n')[0],'[language:]');
});

test('a stored recording with a non-JSON body or an unknown host fails the check',()=>{
 assert.throws(()=>assertRecordingRedacted([{method:'GET',url:'https://c.y.qq.com/x',status:500,headers:{'content-type':'text/html'},body:'<p>夜里的风吹散了你的名字</p>'}]),/non-JSON body/);
 assert.doesNotThrow(()=>assertRecordingRedacted([{method:'GET',url:'https://c.y.qq.com/x',status:500,headers:{'content-type':'text/html'},body:''}]));
 assert.throws(()=>assertRecordingRedacted([json('https://lyrics.example.org/x',{text:'夜里的风吹散了你的名字'})]),/no redaction rule/);
});

test('a JSON row is kept structured only in its exact serialized shape; KRC headers are emptied',()=>{
 const line='夜里的风吹散了你的名字';
 const netease=sheet=>{const [out]=redactInteractions([json('https://netease.example.vercel.app/lyric/new?id=1',{yrc:{lyric:sheet},code:200})],{request,key:KEY});return bodyOf(out).yrc.lyric;};
 // Text in t, a repeated key (JSON.parse keeps only the last) or a fractional t: all text.
 for(const row of [`{"t":"${line}","c":[{"tx":"x"}]}`,`{"t":5000,"c":[{"tx":"x","or":"${line}","or":""}]}`,`{"t":5000,"t":0,"c":[{"tx":"${line}"}]}`,`{"t":0.5,"c":[{"tx":"${line}"}]}`])
  assert.ok(!netease(`${row}\n[10000,2000](10000,500,0)春`).includes(line),row);
 // A name header keeps the song's own names; anything else in it is text.
 const lrc=synced=>{const [out]=redactInteractions([json('https://lrclib.net/api/get?id=1',{id:1,trackName:'Night',artistName:'Band',syncedLyrics:synced})],{request,key:KEY});return bodyOf(out).syncedLyrics;};
 assert.equal(lrc(`[ti:测试之歌]\n[ar:歌手甲]\n[00:10.00]春风吹过我的窗前`).split('\n').slice(0,2).join('\n'),'[ti:测试之歌]\n[ar:歌手甲]');
 for(const tag of ['ti','ar','al'])assert.ok(!lrc(`[${tag}:${line}]\n[00:10.00]春风吹过我的窗前`).includes(line),tag);
 // NetEase's credit rows carry t -1 and stay whole.
 const credit='{"t":-1,"c":[{"tx":"作曲: "},{"tx":"曲人丙"}]}';
 assert.equal(netease(`${credit}\n[10000,2000](10000,500,0)春`).split('\n')[0],credit);
 // Every KRC [language:] header row is emptied: the backend never reads one.
 // A header inside another row refuses the recording, and a stored sheet
 // with a non-empty header fails the check.
 const codec=[64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105];
 const encode=text=>Buffer.concat([Buffer.from('krc1'),Buffer.from(deflateSync(Buffer.from(text)).map((b,i)=>b^codec[i%16]))]).toString('base64');
 const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64');
 const body='[1000,900]<0,300,0>春<300,300,0>风<600,300,0>吹';
 const typed=b64({content:[],contentV2:[{language:0,type:1,lyricContent:[[`Composer: ${line}`]]}],version:1});
 const duplicate=Buffer.from(`{"version":"${line}","version":1,"content":[]}`).toString('base64');
 const kugou2=text=>redactInteractions([json('https://lyrics.kugou.com/download?id=1',{status:200,fmt:'krc',content:encode(text)})],{request,key:KEY})[0];
 const out=kugou2(`[language:${typed}]\n${body}\n[language:${duplicate}]`);
 const sheet=decodeKRC(bodyOf(out).content);
 assert.deepEqual([sheet.split('\n')[0],sheet.split('\n')[2]],['[language:]','[language:]']);
 assert.ok(!sheet.includes(typed)&&!sheet.includes(duplicate));
 assert.doesNotThrow(()=>assertRecordingRedacted([out]));
 assert.throws(()=>kugou2(`${body}[language:${typed}]`),/not a row of its own/);
 assert.throws(()=>assertRecordingRedacted([json('https://lyrics.kugou.com/download?id=1',{status:200,fmt:'krc',content:encode(`[language:${typed}]\n${body}`)})]),/\[language:\] header from lyrics\.kugou\.com that is not empty/);
 // Kugou's base64 LRC sheets follow the same rule.
 const lrcBody='[00:01.00]春风吹过我的窗前';
 const kugouLRC=text=>redactInteractions([json('https://lyrics.kugou.com/download?id=2',{status:200,fmt:'lrc',content:Buffer.from(text).toString('base64')})],{request,key:KEY})[0];
 const lrcOut=kugouLRC(`[language:${typed}]\n${lrcBody}`);
 const lrcSheet=Buffer.from(bodyOf(lrcOut).content,'base64').toString('utf8');
 assert.equal(lrcSheet.split('\n')[0],'[language:]');
 assert.ok(!lrcSheet.includes(typed));
 assert.doesNotThrow(()=>assertRecordingRedacted([lrcOut]));
 assert.throws(()=>kugouLRC(`${lrcBody}[language:${typed}]`),/not a row of its own/);
 assert.throws(()=>assertRecordingRedacted([json('https://lyrics.kugou.com/download?id=2',{status:200,fmt:'lrc',content:Buffer.from(`[language:${typed}]\n${lrcBody}`).toString('base64')})]),/\[language:\] header from lyrics\.kugou\.com that is not empty/);
});

test('a QRC title tag and split metadata heading survive compatibility spelling without preserving performed text',()=>{
 const heading='[0,900]星(0,300)光(300,300)II(600,300) - Jane(900,300) Zhang(1200,300)';
 const qrc='[ti:星光Ⅱ]\n'+heading+'\n[2000,1600]春天的花开在山上';
 const [out]=redactInteractions([json('https://c.y.qq.com/lyric?id=1',{lyric:encryptQRC(qrc),code:0})],
  {request:{recording:{metadata:{title:'星光II',artists:['Jane Zhang']}}},key:KEY});
 const plain=decryptQRC(bodyOf(out).lyric);
 assert.ok(plain.startsWith('[ti:星光Ⅱ]\n'+heading+'\n'));
 assert.ok(!plain.includes('春天的花开在山上'));
});

test('NetEase artist lookup accepts only the reviewed no-match label as new message text',()=>{
 const reply=message=>json('https://netease.example.vercel.app/search?keywords=x',{code:404,message});
 const [saved]=redactInteractions([reply('无相关艺人')],{request,key:KEY});
 assert.equal(bodyOf(saved).message,'无相关艺人');
 assert.throws(()=>redactInteractions([reply('无相关艺人测试歌词')],{request,key:KEY}),/unreviewed text/);
});

test('a single Han title stays in the tag and heading without exempting that character in performed rows',()=>{
 const heading='[0,1500]春 (0,200)(《山林》电视剧插曲)(200,600) - Test(800,700)';
 const qrc='[ti:春]\n'+heading+'\n[ti:春风吹过我的窗前]\n[2000,1600]春风吹过我的窗前';
 const [out]=redactInteractions([json('https://c.y.qq.com/lyric?id=1',{lyric:encryptQRC(qrc),code:0})],
  {request:{recording:{metadata:{title:'春',artists:['Test']}}},key:KEY});
 const plain=decryptQRC(bodyOf(out).lyric);
 assert.ok(plain.startsWith('[ti:春]\n[0,1500]春 '));
 assert.ok(!plain.includes('[ti:春风吹过我的窗前]'));
 assert.ok(!plain.includes('[2000,1600]春'));
});
