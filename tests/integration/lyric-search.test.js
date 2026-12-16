import test from 'node:test';
import assert from 'node:assert/strict';
import {createLyricSearchService} from '../../api/utils/lyric-search.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
const record={id:34750760,trackName:'父親',artistName:'筷子兄弟',albumName:'父親',duration:300,
  plainLyrics:'第一行\n第二行',syncedLyrics:'[00:26.29]第一行\n[00:42.00]第二行'};
const hints={title:'父亲',artist:'筷子兄弟',artists:['筷子兄弟'],duration:280.289,album:'父亲'};
const call=async(service,body)=>{const res=createMockRes();await service(createMockReq({body}),res);return res;};
const fixture=(overrides={})=>createLyricSearchService({searchLRCLIB:async()=>[record],searchNetEase:async()=>[],...overrides});
test('search retains readable words for a duration mismatch without recording proof',async()=>{
  const res=await call(fixture(),{action:'search_lyrics',query:'父亲 筷子兄弟',hints});
  assert.equal(res.statusCode,200);const candidate=res.body.candidates[0];
  assert.equal(candidate.namesMatch,true);assert.equal(candidate.duration,300);assert.equal(candidate.durationMatches,false);
  assert.equal(candidate.lines.length,2);assert.equal(candidate.provider,'lrclib');assert.equal(candidate.itemID,'34750760');
  assert.equal(res.body.recordingBinding,undefined);assert.equal(candidate.recordingBinding,undefined);
});
test('ranking prefers matching performer and close duration while retaining alternatives',async()=>{
  const res=await call(fixture({searchLRCLIB:async()=>[{...record,id:1,artistName:'Another performer'},record,{...record,id:2,duration:280.3}]}),
    {action:'search_lyrics',query:'父亲',hints});
  assert.deepEqual(res.body.candidates.map(c=>c.itemID),['2','34750760','1']);
  assert.equal(res.body.candidates[2].namesMatch,false);
});
test('native words rank above romanization, not above an unrelated performer identity',async()=>{
 const romanized={...record,id:1,duration:hints.duration,syncedLyrics:'[00:20]Synthetic romanized words\n[00:24]More phonetic words'};
 const native={...record,id:2,duration:hints.duration,syncedLyrics:null};
 const service=fixture({searchLRCLIB:async()=>[romanized,native,{...native,id:3,artistName:'Another performer'}],previewLRCLIB:async()=>romanized});
 const response=await call(service,{action:'search_lyrics',query:'父亲',hints});
 assert.deepEqual(response.body.candidates.map(candidate=>candidate.itemID),['2','1','3']);
 const preview=await call(service,{action:'preview_lyrics',provider:'lrclib',itemID:'1'});
 assert.equal(preview.statusCode,200);assert.equal(preview.body.candidate.lines[0].text,'Synthetic romanized words');
});
test('one provider failure preserves results and reports the failed source',async()=>{
  const res=await call(fixture({searchNetEase:async()=>{throw new Error('down');}}),{action:'search_lyrics',query:'父亲',hints});
  assert.equal(res.statusCode,200);assert.equal(res.body.candidates.length,1);assert.deepEqual(res.body.unavailable,['netease']);
});
test('preview fetches an allowlisted source, preserves original labels, and cleans credit rows',async()=>{
  const service=fixture({previewLRCLIB:async()=>({...record,syncedLyrics:'[00:01.00]作词：王太利\n'+record.syncedLyrics})});
  const res=await call(service,{action:'preview_lyrics',provider:'lrclib',itemID:'34750760'});
  assert.equal(res.statusCode,200);assert.equal(res.body.candidate.title,'父親');assert.equal(res.body.candidate.lines.length,2);
});
test('invalid queries, extra fields, arbitrary providers and URL-shaped IDs fail before I/O',async()=>{
  const service=fixture({previewLRCLIB:()=>assert.fail('unexpected network'),searchLRCLIB:()=>assert.fail('unexpected network')});
  for(const body of [{action:'search_lyrics',query:''},{action:'search_lyrics',query:'x'.repeat(501)},
    {action:'search_lyrics',query:'父亲',url:'https://example.com'},
    {action:'preview_lyrics',provider:'other',itemID:'1'},
    {action:'preview_lyrics',provider:'lrclib',itemID:'https://example.com'},
    {action:'search_lyrics',query:'父亲',hints:{title:'父亲',artist:'筷子兄弟',duration:-1}}]) {
    assert.equal((await call(service,body)).statusCode,400);
  }
});
test('empty, instrumental, oversized and wrong-ID previews cannot become readable attachments',async()=>{
  for(const value of [{...record,plainLyrics:'',syncedLyrics:'',instrumental:true},
    {...record,id:999}, {...record,plainLyrics:'x'.repeat(4001),syncedLyrics:null}]) {
    const res=await call(fixture({previewLRCLIB:async()=>value}),{action:'preview_lyrics',provider:'lrclib',itemID:'34750760'});
    assert.equal(res.statusCode,404);
  }
});

test('additional providers require an explicit opt in and never change legacy search results',async()=>{
  let kugou=0,qq=0;
  const service=fixture({
    searchKugou:async()=>{kugou++;return [{id:'7',title:'父親 (Live)',artist:'筷子兄弟',duration:310}];},
    searchQQ:async()=>{qq++;return [{id:'7',title:'父親',artist:'筷子兄弟',creditedArtistNames:['筷子兄弟'],album:'原版',duration:280}];}
  });
  const old=await call(service,{action:'search_lyrics',query:'父亲',hints});
  assert.equal(kugou,0);assert.equal(old.body.candidates.every(c=>c.provider==='lrclib'),true);
  assert.equal(qq,0);
  const next=await call(service,{action:'search_lyrics',query:'父亲',hints,providers:['lrclib','netease','kugou','qq']});
  assert.equal(next.statusCode,200);assert.equal(kugou,1);
  assert.equal(qq,1);
  assert.equal(next.body.candidates.some(c=>c.provider==='kugou'&&c.itemID==='7'),true);
  const source=next.body.candidates.find(c=>c.provider==='qq');
  assert.equal(source.itemID,'7');assert.equal(source.title,'父親');assert.equal(source.album,'原版');
  assert.equal(source.namesMatch,true);assert.equal(source.durationMatches,true);
  assert.equal(source.lines,undefined);
  for(const providers of [[],['other'],['kugou','kugou'],'kugou'])
    assert.equal((await call(service,{action:'search_lyrics',query:'x',providers})).statusCode,400);
});

test('QQ preview preserves source cues without trusting the playback hints or a discovery query',async()=>{
  const vocalTiming={end:3,segments:[{utf16Start:0,utf16Length:2,text:'原文',start:1,end:3}]};
  const source={provider:'qq',itemID:'7',title:'Other version',artist:'Other artist',duration:30,
    lines:[{text:'原文',timestamp:1,vocalTiming},{text:'下一行',timestamp:4}]};
  const body={action:'preview_lyrics',provider:'qq',itemID:'7',hints};
  const result=await call(fixture({previewQQ:async id=>{assert.equal(id,'7');return source;}}),body);
  assert.equal(result.statusCode,200);
  assert.deepEqual(result.body.candidate,source);
  const wrong=await call(fixture({previewQQ:async()=>({...source,itemID:'8'})}),body);
  assert.equal(wrong.statusCode,404);
});

test('manual results retain each provider’s best candidate within the ranked limit',async()=>{
  const service=fixture({
    searchLRCLIB:async()=>Array.from({length:22},(_,i)=>({...record,id:i+1,duration:280})),
    searchNetEase:async()=>[{id:40,name:'Alternate name',artists:[{name:'Another performer'}],duration:287000}],
    searchKugou:async()=>[{id:'41',title:'Alternate name',artist:'Another performer',duration:290}],
    searchQQ:async()=>[{id:'42',title:'Alternate name',artist:'Another performer',duration:300},
      {id:'43',title:'父親 (Live)',artist:'筷子兄弟',duration:300}]
  });
  const request={action:'search_lyrics',query:'父亲',hints};
  const recovery=await call(service,{...request,providers:['lrclib','netease','kugou']});
  assert.equal(recovery.body.candidates.length,20);
  assert.ok(recovery.body.candidates.every(candidate=>candidate.provider==='lrclib'));
  const manual=await call(service,{...request,providers:['lrclib','netease','kugou','qq']});
  assert.equal(manual.body.candidates.length,20);
  assert.deepEqual(manual.body.candidates.filter(candidate=>candidate.provider==='lrclib').map(candidate=>candidate.itemID),
    Array.from({length:17},(_,i)=>String(i+1)));
  assert.deepEqual(manual.body.candidates.slice(17).map(candidate=>candidate.itemID),['43','40','41']);
});

test('Kugou preview reacquires the exact provider item using an untrusted discovery query',async()=>{
  let captured;
  const service=fixture({previewKugou:async(id,signal,context)=>{
    captured={id,query:context.query,aborted:signal.aborted};
    return {provider:'kugou',itemID:id,title:'Provider title',artist:'Provider artist',duration:300,
      lines:[{text:'原文',timestamp:1},{text:'下一行',timestamp:2}]};
  }});
  const res=await call(service,{action:'preview_lyrics',provider:'kugou',itemID:'7',query:'edited lookup',hints});
  assert.equal(res.statusCode,200);assert.equal(res.body.candidate.title,'Provider title');
  assert.deepEqual(captured,{id:'7',query:'edited lookup',aborted:false});
  assert.equal((await call(service,{action:'preview_lyrics',provider:'kugou',itemID:'7'})).statusCode,400);
});

test('valid optional word cues survive preview while malformed cues preserve the readable row',async()=>{
  const vocalTiming={end:3,segments:[{utf16Start:0,utf16Length:2,text:'原文',start:1,end:3}]};
  for(const timing of [vocalTiming,{...vocalTiming,segments:[{...vocalTiming.segments[0],text:'不同'}]}]) {
    const service=fixture({previewNetEase:async()=>({provider:'netease',itemID:'8',title:'歌',artist:'人',duration:10,
      lines:[{text:'原文',timestamp:1,vocalTiming:timing},{text:'下一行',timestamp:4}]})});
    const res=await call(service,{action:'preview_lyrics',provider:'netease',itemID:'8'});
    assert.equal(res.statusCode,200);assert.equal(res.body.candidate.lines[0].text,'原文');
    assert.deepEqual(res.body.candidate.lines[0].vocalTiming,timing===vocalTiming?vocalTiming:undefined);
  }
});

test('provider preview preserves validated performer evidence for notice-looking sung bodies',async()=>{
  const {makeSelectedDocument,selectedTextHash,validateSelectedDocument}=await import('../../api/utils/song-library/selected-source.js');
  const {hasEmbeddedLyricCredits}=await import('../../api/utils/lyric-annotations.js');
  const body='银河计划X星斗推';
  const service=fixture({previewLRCLIB:async()=>({...record,artistName:'Singer',
    syncedLyrics:`[00:01]${body}\n[00:02]Singer：${body}\n[00:04]普通句`})});
  const res=await call(service,{action:'preview_lyrics',provider:'lrclib',itemID:'34750760'});
  assert.equal(res.statusCode,200);
  const source=res.body.candidate;
  assert.deepEqual(source.lines.map(l=>l.text),[body,'普通句']);
  assert.ok(source.lyricStructure.occurrences[0].sourcePrefix);
  const doc=await makeSelectedDocument(source,{provider:source.provider,itemID:source.itemID,expectedTextHash:selectedTextHash(source.lines)},
    {analyzeLanguageFn:()=>({primary:'en',pronunciation_language:null})});
  assert.equal(hasEmbeddedLyricCredits(doc.response),false);
  assert.doesNotThrow(()=>validateSelectedDocument(doc));
  assert.deepEqual(doc.response.metadata.lyric_structure,source.lyricStructure);
});

test('search ranks usable LRCLIB timing over untimed copies of the same release',async()=>{
 const plain={...record,id:1,duration:232.296,syncedLyrics:null};
 const single={...record,id:2,albumName:'父親 - Single',duration:232};
 const wrapped={...single,id:3,albumName:'Optional("父親")'};
 const invalid={...record,id:4,duration:232,syncedLyrics:'[00:04]第一行\n[03:48]第二行'};
 const duplicate={...record,id:5,duration:232,syncedLyrics:'[00:04]第一行\n[00:04]第二行'};
 const near={...plain,id:6,duration:225.5};
 const search=async records=>(await call(fixture({searchLRCLIB:async()=>records}),{
  action:'search_lyrics',query:'父亲',hints:{...hints,duration:225.5}})).body.candidates;
 for(const inputs of [[plain,single,wrapped,invalid,duplicate],[duplicate,wrapped,invalid,single,plain]]) {
  const results=await search(inputs);
  assert.deepEqual(results.slice(0,2).map(c=>c.itemID),['2','3']);
  assert.equal(results.length,5);
 }
 assert.equal((await search([single,near]))[0].itemID,'6');
});

test('manual Spotify search finds a localized measured release behind a soundtrack caption and a short clock',async()=>{
 const title='星光Ⅱ (《山海Ⅱ》电影主题曲)',artist='River Lee';
 const hints={title,artist,artists:[artist],duration:201,album:'星光II',spotifyItemID:'a'.repeat(22)};
 const body={action:'search_lyrics',query:title+' '+artist,hints,providers:['lrclib','netease','qq']};
 const words=Array.from({length:12},(_,i)=>'銀河星光'+i);
 const reference={id:1,trackName:title,artistName:artist,albumName:hints.album,duration:222,
  syncedLyrics:words.map((w,i)=>'[00:'+String(10+i*4)+'.00]'+w).join('\n')};
 const song={id:2,name:'星光II',artists:[{name:'李河',id:90}],album:{name:'遠方'},duration:222020};
 const qq={id:'3',title:'星光II',artist:'李河',creditedArtistNames:['李河'],album:'山海Ⅱ 电影原声带',duration:222};
 const cover={...qq,id:'4',artist:'另一人',creditedArtistNames:['另一人'],duration:201};
 const lines=words.map((w,i)=>{
  const text=w.replace('銀','银'),start=10+i*4+0.2,end=start+3;
  return {text,timestamp:start,vocalTiming:{end,segments:[{text,start,end,utf16Start:0,utf16Length:text.length}]}};
 });
 const preview={...qq,itemID:'3',provider:'qq',artists:['李河'],lines};
 const run=async(changes={},request=body)=>{
  const service=fixture({searchLRCLIB:async()=>[reference],searchNetEase:async q=>q==='星光II River Lee'?[song]:[],
   searchQQ:async()=>[cover,qq],namesForArtist:async id=>id==='90'?['李河','River Lee']:[],
   previewQQ:async id=>id==='3'?preview:null,previewNetEase:async()=>null,...changes});
  return (await call(service,request)).body.candidates;
 };
 const results=await run();
 assert.equal(results[0].itemID,'3');
 assert.equal(results[0].durationMatches,false);
 assert.equal(results[0].namesMatch,false);
 assert.equal(results[0].lines.length,12);
 assert.equal(results[0].recordingBinding,undefined);
 assert.ok(results.some(r=>r.itemID==='1'));
 assert.ok(results.some(r=>r.itemID==='2'));
 for(const changes of [{namesForArtist:async()=>['李河']},{previewQQ:async()=>null},{previewQQ:async()=>{throw Error('down')}},
  {previewQQ:async()=>({...preview,artist:'另一人'})},{previewQQ:async()=>({...preview,lines:lines.slice(0,-1)})},
  {previewQQ:async()=>({...preview,lines:lines.map((l,i)=>i===11?{
   ...l,timestamp:l.timestamp+1,vocalTiming:{end:l.vocalTiming.end+1,
    segments:l.vocalTiming.segments.map(s=>({...s,start:s.start+1,end:s.end+1}))}}:l)})},
  {searchLRCLIB:async()=>[reference,{...reference,id:7,duration:228}]},
  {searchQQ:async()=>[cover,{...qq,title:'星光II (Live)'}]}])
  assert.equal((await run(changes))[0].itemID,'1');
 const bounded=await run({searchTimeoutMs:80,previewNetEase:async()=>new Promise(()=>{})});
 assert.equal(bounded[0].itemID,'3');
 const fail=async()=>{throw Error('unexpected preview')};
 const edited=await run({searchNetEase:async q=>{assert.equal(q,'自定搜索');return []},previewQQ:fail},{...body,query:'自定搜索'});
 assert.equal(edited[0].itemID,'1');
});

test('manual Spotify search ranks the reviewed listing above conflicting line sheets only after checking the preview',async()=>{
 const artist='Da Zhuang',title='我們不一樣',duration=268.347;
 const hints={title,artist,artists:[artist],album:title,duration,spotifyItemID:'5jAzbbwO0LlXUEE0iL02aQ'};
 const request={action:'search_lyrics',providers:['lrclib','qq'],query:title+' '+artist,hints};
 const lineSheet={...record,trackName:title,artistName:artist,albumName:title,duration:271};
 const qq={id:'202658270',title:'我们不一样',artist:'大壮',creditedArtistNames:['大壮'],album:'我们不一样',duration:270};
 const lines=[10,20].map(start=>({text:'歌',timestamp:start,vocalTiming:{end:start+1,
  segments:[{text:'歌',start,end:start+1,utf16Start:0,utf16Length:1}]}}));
 const preview={...qq,provider:'qq',itemID:qq.id,title:'我们不一样 (《这！就是街舞》第八期背景音乐)',lines};
 const first=async(body=request,listing=qq,source=preview)=>{
  const service=fixture({searchLRCLIB:async()=>[lineSheet,{...lineSheet,id:2}],
   searchQQ:async()=>[listing],previewQQ:async()=>source});
  return (await call(service,body)).body.candidates[0];
 };
 const top=await first();
 assert.equal(top.itemID,qq.id);
 assert.equal(top.namesMatch,false);
 assert.equal(top.recordingBinding,undefined);
 assert.equal(top.lines.length,2);
 for(const changed of [{album:'other'},{duration:268.348},{spotifyItemID:'b'.repeat(22)}])
  assert.equal((await first({...request,hints:{...hints,...changed}})).provider,'lrclib');
 assert.equal((await first({...request,query:'大壮'})).provider,'lrclib');
 assert.equal((await first(request,{...qq,id:'1'})).provider,'lrclib');
 assert.equal((await first(request,qq,{...preview,artist:'其他'})).provider,'lrclib');
 assert.equal((await first(request,qq,{...preview,lines:lines.map(({text,timestamp})=>({text,timestamp}))})).provider,'lrclib');
});

test('unregistered Spotify QQ preview beats LRCLIB lines and plain text in either order without overriding identity',async()=>{
 const h={...hints,spotifyItemID:'p'.repeat(22)};
 const body={action:'search_lyrics',query:h.title+' '+h.artist,providers:['lrclib','qq'],hints:h};
 const plain={...record,id:1,duration:h.duration,syncedLyrics:null},timed={...record,id:2,duration:282};
 const qq={id:'3',title:h.title,artist:h.artist,creditedArtistNames:h.artists,album:h.album,duration:282};
 const lines=[10,25].map(start=>({text:'歌',timestamp:start,vocalTiming:{end:start+1,
  segments:[{text:'歌',start,end:start+1,utf16Start:0,utf16Length:1}]}}));
 const preview={...qq,provider:'qq',itemID:qq.id,lines};
 const run=async(source=preview,list=[qq],records=[plain,timed])=>(await call(fixture({searchLRCLIB:async()=>records,
  searchQQ:async()=>list,previewQQ:async()=>source}),body)).body.candidates;
 for(const order of [[plain,timed],[timed,plain]]){
  const results=await run(preview,[qq],order);
  assert.deepEqual(results.map(r=>r.itemID),['3','2','1']);
  assert.equal(results[0].lines.length,2);
  assert.equal(results[0].recordingBinding,undefined);
 }
 for(const changed of [null,{...preview,artist:'Cover'},{...preview,lines:lines.slice(0,1)},
  {...preview,lines:lines.map(({text,timestamp})=>({text,timestamp}))}])
  assert.equal((await run(changed))[0].itemID,'2');
 for(const changed of [{title:h.title+' (Live)'},{album:'Other'},{duration:290}])
  assert.equal((await run({...preview,...changed},[{...qq,...changed}]))[0].itemID,'2');
 assert.equal((await run(null,[],[plain]))[0].itemID,'1');
});

test('unregistered short playback can surface an exact QQ performance corroborated across two credits and different line breaks',async()=>{
 const h={...hints,artist:'Artist',artists:['Artist'],spotifyItemID:'t'.repeat(22)};
 const body={action:'search_lyrics',query:h.title+' '+h.artist,providers:['lrclib','qq'],hints:h};
 const qq={id:'3',title:h.title,artist:'歌手',creditedArtistNames:['歌手'],album:h.album,duration:300};
 const lines=Array.from({length:16},(_,i)=>{const start=15+i*2,text='歌'+i;
  return {text,timestamp:start,vocalTiming:{end:start+1,segments:[{text,start,end:start+1,utf16Start:0,utf16Length:text.length}]}};
 });
 const sheet=(artistName,id,step,duration)=>({...record,artistName,id,duration,syncedLyrics:lines.map((l,i)=>
  i%step?'':'[00:'+l.timestamp+'.10]'+lines.slice(i,i+step).map(row=>row.text).join('')).filter(Boolean).join('\n')});
 const a=sheet(h.artist,1,2,301),b=sheet(qq.artist,2,1,299);
 const run=async(sheets,rows=lines,listing=[qq])=>(await call(fixture({searchLRCLIB:async()=>sheets,
  searchQQ:async()=>listing,previewQQ:async()=>({...qq,itemID:qq.id,provider:'qq',lines:rows})}),body)).body.candidates[0];
 const first=await run([a,b]);
 const direct={...qq,artist:h.artist,creditedArtistNames:h.artists};
 const ordinary=fixture({searchLRCLIB:async()=>[a],searchQQ:async()=>[direct],
  previewQQ:async()=>({...direct,itemID:direct.id,provider:'qq',lines})});
 assert.equal((await call(ordinary,body)).body.candidates[0].itemID,'3');
 assert.equal(first.itemID,'3');assert.equal(first.durationMatches,false);assert.equal(first.namesMatch,false);
 assert.equal(first.recordingBinding,undefined);
 for(const bad of [[a],[b],[a,{...b,artistName:'其他'}],[a,{...b,syncedLyrics:b.syncedLyrics.replace('歌13','歌21')}],
  [a,{...b,syncedLyrics:b.syncedLyrics.replace('41.10','42.10')}],[a,{...b,albumName:'Live'}]])
  assert.equal((await run(bad)).provider,'lrclib');
 assert.equal((await run([a,b],lines.slice(0,-1))).provider,'lrclib');
 assert.equal((await run([a,b],lines,[qq,{...qq,id:'4'}])).provider,'lrclib');
});

test('剛好遇見你 at 201.538 seconds ranks corroborated QQ first without assigning a Spotify binding',async()=>{
 const title='剛好遇見你',artist='Li Yugang';
 const hints={title,artist,artists:[artist],album:title,duration:201.538,spotifyItemID:'6ctSpunCZTLtBLmuBQffOH'};
 const body={action:'search_lyrics',query:title+' '+artist,providers:['lrclib','qq'],hints};
 const qq={id:'109191643',title:'刚好遇见你',artist:'李玉刚',creditedArtistNames:['李玉刚'],album:'刚好遇见你',duration:200};
 const lines=Array.from({length:8},(_,i)=>{const start=13+i*4,text='測試'+i;
  return {text,timestamp:start,vocalTiming:{end:start+1,segments:[{text,start,end:start+1,utf16Start:0,utf16Length:text.length}]}};
 });
 const syncedLyrics=lines.map(l=>'[00:'+l.timestamp+'.10]'+l.text).join('\n');
 const a={id:10131504,artistName:artist,trackName:title,albumName:title,duration:200,syncedLyrics};
 const b={...a,id:3693755,artistName:'李玉剛',duration:202};
 const run=async sheets=>(await call(fixture({searchLRCLIB:async()=>sheets,searchQQ:async()=>[qq],
  previewQQ:async()=>({...qq,provider:'qq',itemID:qq.id,lines})}),body)).body.candidates[0];
 const first=await run([a,b]);
 assert.equal(first.itemID,qq.id);
 assert.equal(first.namesMatch,false);
 assert.equal(first.durationMatches,true);
 assert.equal(first.recordingBinding,undefined);
 for(const bad of [[a],[a,{...b,artistName:'李先生'}],[a,{...b,syncedLyrics:syncedLyrics.replace('41.10','42.10')}]])
  assert.equal((await run(bad)).provider,'lrclib');
});

test('title-only recovery can find a second provider by the sole native credit without relabeling it',async()=>{
 const providers=['lrclib','netease','kugou'],queries=[];
 const service=fixture({searchKugou:async()=>[],searchNetEase:async q=>{
  queries.push(q);return q==='父亲 筷子兄弟'?[{name:'父親',id:54,artists:[{name:'筷子兄弟'}],album:{name:'父亲'},duration:300000}]:[];
 }});
 const request={action:'search_lyrics',providers,query:'父亲',hints:{...hints,artist:'Chopstick Brothers',artists:['Chopstick Brothers'],duration:300,spotifyItemID:'123456789abcdefghijklm'}};
 const res=await call(service,request);
 assert.deepEqual(queries,['父亲','父亲 筷子兄弟']);
 assert.deepEqual(res.body.candidates.map(c=>c.provider).sort(),['lrclib','netease']);
 assert.ok(res.body.candidates.every(c=>!c.namesMatch&&c.artist==='筷子兄弟'));
 for(const patch of [{album:'别的'},{duration:340},{artists:['A','B']}]){
  queries.length=0;await call(service,{...request,hints:{...request.hints,...patch}});assert.deepEqual(queries,['父亲']);
 }
});
test('native spelling supplementation never chooses between competing artists or suppresses a provider outage',async()=>{
 const request={action:'search_lyrics',providers:['lrclib','netease','kugou'],query:'父亲',
  hints:{...hints,artist:'Chopstick Brothers',artists:['Chopstick Brothers'],duration:300,spotifyItemID:'123456789abcdefghijklm'}};
 const song={name:'父親',id:54,artists:[{name:'筷子兄弟'}],album:{name:'父亲'},duration:300000};
 for(const mode of ['found','conflict','outage','ambiguous']){
  const queries=[],service=fixture({searchKugou:async()=>[],searchNetEase:async()=>mode==='ambiguous'?[song,{...song,id:55,artists:[{name:'別人'}]}]:[song],
   searchLRCLIB:async q=>{
    queries.push(q);if(mode==='outage')throw Error('unavailable');
    if(q==='父亲')return [];
    return mode==='conflict'?[record,{...record,id:77,artistName:'別人'}]:[record];
   }});
  const res=await call(service,request);
  assert.equal(res.statusCode,200);
  assert.equal(queries.length,['outage','ambiguous'].includes(mode)?1:2);
  assert.equal(res.body.candidates.some(c=>c.provider==='lrclib'),mode==='found');
  assert.deepEqual(res.body.unavailable,mode==='outage'?['lrclib']:[]);
 }
});
test('a full recovery page can add a witness without displacing any possible match',async()=>{
 const request={action:'search_lyrics',providers:['lrclib','netease','kugou'],query:'父亲',
  hints:{...hints,artist:'Chopstick Brothers',artists:['Chopstick Brothers'],duration:300,spotifyItemID:'123456789abcdefghijklm'}};
 const song={name:'父親',id:54,artists:[{name:'筷子兄弟'}],album:{name:'父亲'},duration:300000};
 for(const full of [false,true]){
  const page=[song,...Array.from({length:29},(_,i)=>({...song,id:i+60,duration:full?300000:360000}))];
  const res=await call(fixture({searchKugou:async()=>[],searchNetEase:async()=>page,
   searchLRCLIB:async q=>q==='父亲'?[]:[record]}),request);
  assert.equal(res.body.candidates.length,20);
  assert.ok(res.body.candidates.some(c=>c.itemID==='54'));
  assert.equal(res.body.candidates.some(c=>c.provider==='lrclib'),!full);
 }
});
