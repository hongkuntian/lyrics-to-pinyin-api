import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateSchema} from './schema-validator.js';
import {libraryDB,source} from '../helpers/library-db.js';
import {createSongLibraryService as createSongLibraryHandler} from '../../api/song-library.js';
import {parseTranslation} from '../../api/utils/song-library/translation.js';
import {cleanLyrics} from '../../api/utils/lyric-quality.js';
import {makeDocument} from '../../api/utils/song-library/document.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';

const schema=JSON.parse(await readFile(new URL('../../contracts/song-library.schema.json',import.meta.url)));
test('song library document, job, translation, status, report and error follow the versioned contract',async t=> {
  const {db,store}=await libraryDB();t.after(()=>db.close());const pending=[];
  const handler=createSongLibraryHandler({store,selectionRevision:'contract',apiKey:'test',loadLyrics:async()=>source.response,
    generateFn:async doc=>({content:parseTranslation(JSON.stringify({translations:{L0001:'Make a song of today.'},sourceNotes:[]}),doc),actualMicros:1000,response:{}}),
    explainFn:async(doc,translation,selection)=>({content:{meaning:'turn into through singing',context:'The day becomes a song.',grammar:'Result complement.',uncertainty:'',sourceQuote:selection.text},actualMicros:500,response:{id:'study'}}),
    waitUntilFn:task=>pending.push(task)});
  async function call(body) {
    const res={setHeader(){},status(code){this.code=code;return this;},json(value){this.body=value;}};
    await handler({method:'POST',lyricaUser:await store.authenticate('token-a'),headers:{authorization:'Bearer token-a'},body},res);
    assert.deepEqual(validateSchema(schema,res.body),[]);return res.body;
  }
  const {document}=await call({action:'lyrics',recording:{catalog_id:'123',artist:'Test artist',title:'Original test song',duration:12}});
  assert.equal((await call({action:'current',documentID:document.id,sourceHash:document.sourceHash})).state,'missing');
  const {job}=await call({action:'translate',documentID:document.id,sourceHash:document.sourceHash});
  await Promise.all(pending);
  const ready=await call({action:'translate',documentID:document.id,sourceHash:document.sourceHash});
  const selection={action:'explain',documentID:document.id,sourceHash:document.sourceHash,translationID:ready.translation.id,sourceID:'L0001',lower:'3',upper:'5'};
  assert.equal((await call(selection)).state,'preparing');await Promise.all(pending);
  assert.equal((await call(selection)).explanation.sourceQuote,'唱成');
  assert.equal(ready.state,'ready');assert.equal(ready.translation.rejectedNotes,undefined);
  assert.equal((await call({action:'current',documentID:document.id,sourceHash:document.sourceHash,revisionID:ready.translation.id})).state,'unchanged');
  const status=await call({action:'status',jobID:job.id});
  assert.deepEqual(status.translation,ready.translation);
  await call({action:'report',documentID:document.id,translationID:ready.translation.id,sourceID:'L0001',category:'translation',detail:'Review the meaning.'});
  await call({action:'invalid'});
  // Lyric source feedback: shown and kept totals for the automatic document.
  assert.deepEqual(await call({action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash,shown:true}),{version:1,state:'recorded'});
  assert.deepEqual(await call({action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash,kept:'words'}),{version:1,state:'recorded'});
  assert.deepEqual(await call({action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash,kept:'lyrics'}),{version:1,code:'invalid_request'});
  // Starter songs: the pool in a server-chosen order, then what was shown and picked.
  const {starters}=await call({action:'starters',languages:['yue','es']});
  assert.deepEqual(starters.map(entry=>entry.language),['yue','es']);
  assert.ok(starters.every(entry=>entry.songs.length>=7&&entry.songs.every(song=>song.recordings.length>=1)));
  assert.deepEqual(await call({action:'starter_event',shown:starters.map(entry=>entry.songs[0].id)}),{version:1,state:'recorded'});
  assert.deepEqual(await call({action:'starter_event',picked:starters[0].songs[0].id}),{version:1,state:'recorded'});
  assert.deepEqual(await call({action:'starter_event',picked:'unknown'}),{version:1,code:'invalid_request'});
  assert.deepEqual((await db.query('SELECT shown::int AS shown,picked::int AS picked FROM starter_song_totals ORDER BY picked DESC')).rows,[{shown:1,picked:1},{shown:1,picked:0}]);
  for(const malformed of [{version:1,starters:[{language:'yue'}]},{version:1,starters:[{language:'yue',songs:[{...starters[0].songs[0],year:'1977'}]}]},
    {version:1,starters:[{language:'yue',songs:[{...starters[0].songs[0],recordings:[{catalog_id:1}]}]}]},{version:1,starters:'yue'},{version:1,state:'counted'},{version:2,state:'recorded'}])
    assert.ok(validateSchema(schema,malformed).length,JSON.stringify(malformed).slice(0,80));
  assert.ok(validateSchema(schema,{...ready,version:2}).length);
  const missingLineText=structuredClone(ready);delete missingLineText.translation.lines[0].text;
  assert.ok(validateSchema(schema,missingLineText).length);
});

test('song library v1 carries clean vocal rows and retains annotation metadata',()=>{
  const normalized=cleanLyrics({lines:[{text:'张极Jeremy：',timestamp:2},{text:'一起唱',timestamp:3}]},{artist:'TOP Debut Boy Group'});
  const response=structuredClone(source.response);
  response.lines=normalized.lines.map(l=>({original:l.text,romanized:'yì qǐ chàng',timestamp:l.timestamp}));
  response.metadata.lyric_structure=normalized.lyricStructure;
  const document=publicDocument(makeDocument({catalog_id:'123',artist:'Test artist',title:'Original test song',duration:12},response,'current'));
  const payload={version:1,state:'ready',document};
  assert.deepEqual(validateSchema(schema,payload),[]);
  assert.equal(document.response.metadata.lyric_structure.version,'lyric-annotations-3');
  const malformed=structuredClone(payload);malformed.document.structure.occurrences[0].sourceID=2;
  assert.ok(validateSchema(schema,malformed).length);
  malformed.document.structure=structuredClone(document.structure);malformed.document.structure.version='unknown';
  assert.ok(validateSchema(schema,malformed).length);
});
