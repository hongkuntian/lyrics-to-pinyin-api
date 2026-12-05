import assert from 'node:assert/strict';
import test from 'node:test';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {RecordingMismatchError} from '../../api/utils/recording-match.js';
import {parseYRC} from '../../api/utils/netease-yrc.js';
import {lyricRequestKey,recordingRequest} from '../../api/utils/song-library/document.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {libraryDB} from '../helpers/library-db.js';
import {streamResponse,frames} from '../helpers/stream-http.js';

const recording={catalog_id:'893291710',title:'愛如潮水',artist:'Jeff Chang',album:'永恆金曲 (典藏精選)',duration:272.640,storefront:'ca'};
const control={...recording,catalog_id:'431827867',album:'絕對收藏 張信哲',duration:270.640};
const logger={info(){},error(){}};
const yrc='[1000,1000](1000,1000,0)甲\n[220000,1000](220000,1000,0)乙';
const words='netease:28819834:yrc';

function setup({accepted=true,noAnchor=false,splitAnchor=false,measuredFallback=false}={}) {
  const observations={reviewed:0,netEase:0,anchors:0};
  let approve=accepted;
  const song=(id,source,artist,title,context)=>
    ({id,source,artist,title,album:context.album,duration:context.duration});
  const netease={name:'NeteaseAPI',supportsVocalTiming:true,
    async searchSong(artist,title,context){
      observations.netEase++;
      if(measuredFallback)return song(25583659,'netease',artist,title,context);
      throw new RecordingMismatchError('duplicate_candidates');
    },
    async getLyrics(id){return parseYRC(yrc,{songId:id,duration:272.640});}};
  const lrc={name:'LRCAPI',async searchSong(artist,title,context){
    return song(25583659,'lrclib',artist,title,context);
  },async getLyrics(){
    return {source:'lrclib',songId:25583659,lines:[{text:'甲',timestamp:1},{text:'乙',timestamp:220}]};
  }};
  const service=createMusicRomanizeService({redis:null,logger,hedgeDelayMs:0,speculativeDiscovery:true,
    getAvailableAPIsFn:()=>[netease,lrc],
    async resolveCatalogAliasesFn(request){
      observations.anchors++;
      const aliases=[];
      if(noAnchor)return aliases;
      const {catalog_id,storefront,artist,title,album,duration}=request;
      const accepted_request={catalog_id,artist,title,album,duration};
      const row={catalog_id,storefront:storefront??'ca',artist,title,album,duration};
      const catalogItems=splitAnchor?[{...row,title:'Different title'},{...row,artist:'Different artist'}]:[row];
      return Object.assign(aliases,{catalogItems,resolution:{version:'catalog-recording-1',method:'same_catalog_id',
        requested:{catalog_id,storefront:storefront??null},accepted_request,
        canonical_recording_id:'apple:'+catalog_id,canonical_context:{artist,title},
        catalog_items:[{catalog_id,storefront:storefront??'ca',provenance:'itunes'}],searches:[accepted_request]}});
    },
    async readReviewedWordTimingFn(review){
      observations.reviewed++;
      if(!approve)return null;
      const song={id:Number(review.sourceID),artist:review.sourceArtist,title:review.title,album:review.sourceAlbum,
        duration:review.sourceDuration,source:'netease'};
      const lyrics=parseYRC(yrc,{songId:song.id,duration:song.duration});
      // The unit test exercises real YRC fingerprint validation. Replay the
      // already validated source here without storing any real lyric bytes.
      lyrics.timingSource.revision=review.revision;
      return {song,lyrics};
    }});
  return {service,observations,approve:()=>{approve=true;}};
}

async function call(handler,body){
  const res=createMockRes();
  await handler({...createMockReq({body}),lyricaUser:{id:'reader-a'}},res);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));
  return res.body;
}

test('automatic exact Apple lookup serves reviewed YRC in JSON and progressive delivery',async()=>{
  const {service,observations}=setup();
  const response=await call(service,recording);
  assert.equal(response.metadata.lyric_timing.source,words);
  assert.equal(response.metadata.lyric_timing.recordingID,recording.catalog_id);
  assert.equal(response.lines.filter(row=>row.vocalTiming?.segments.length).length,2);
  assert.equal(response.metadata.recording_match.method,'catalog_alias');
  assert.equal(observations.reviewed,1);
  assert.equal(observations.netEase,0);
  await call(service,recording);
  assert.equal(observations.reviewed,1);
  const stream=streamResponse();
  await service(createMockReq({body:{...recording,options:{refresh:true,delivery:'progressive-v1'}}}),stream);
  const output=frames(stream);
  assert.equal(output.at(-1).event,'complete');
  assert.equal(output.at(-1).response.metadata.lyric_timing.source,words);
  const other=await call(service,control);
  assert.equal(other.metadata.lyric_timing,undefined);
  assert.equal(other.song.id,25583659);
  assert.equal(observations.reviewed,2);
});

test('missing proof and failed reviewed source preserve the independently admitted fallback',async()=>{
  for(const setupOptions of [{noAnchor:true},{splitAnchor:true},{accepted:false}]){
    const {service,observations}=setup(setupOptions);
    const result=await call(service,recording);
    assert.equal(result.song.id,25583659);
    assert.equal(result.metadata.lyric_timing,undefined);
    assert.equal(observations.reviewed,setupOptions.noAnchor||setupOptions.splitAnchor?0:1);
    assert.ok(observations.netEase>0);
  }
});

test('stale line-only head upgrades in the library without moving a sibling request',async t=>{
  const {db,store}=await libraryDB();
  t.after(()=>db.close());
  const {service,approve}=setup({accepted:false});
  const library=createSongLibraryService({store,loadLyrics:lyricLoader(service),selectionRevision:SELECTION_REVISION,logger});
  const body={action:'lyrics',recording};
  const old=(await call(library,body)).document;
  assert.equal(old.response.song.id,25583659);
  const siblingKey=lyricRequestKey(recordingRequest(control));
  await db.query('INSERT INTO lyric_requests(request_key,selection_revision,document_id) VALUES($1,$2,$3)',[siblingKey,SELECTION_REVISION,old.id]);
  await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes' WHERE request_key=$1",[lyricRequestKey(recording)]);
  approve();
  const upgraded=(await call(library,body)).document;
  assert.notEqual(upgraded.id,old.id);
  assert.equal(upgraded.canonicalRecordingID,null);
  assert.equal(upgraded.response.metadata.lyric_timing.source,words);
  const reopen=(await call(library,body)).document;
  assert.equal(reopen.id,upgraded.id);
  assert.deepEqual(reopen.response.metadata.lyric_timing,upgraded.response.metadata.lyric_timing);
  assert.equal((await store.documentForRequest(siblingKey,SELECTION_REVISION)).id,old.id);
  assert.equal(await store.isGenerationDocumentCurrent(await store.document(upgraded.id),SELECTION_REVISION),true);
  const stored=await store.documentForRequest(lyricRequestKey(recording),SELECTION_REVISION);
  assert.throws(()=>publicDocument(stored,recordingRequest(control)),{code:'recording_mismatch'});
  assert.ok(await store.document(old.id));

  const localized={...recording,artist:'張信哲'};
  const localizedBody={action:'lyrics',recording:localized};
  const localizedDoc=(await call(library,localizedBody)).document;
  assert.notEqual(localizedDoc.id,reopen.id);
  assert.equal(localizedDoc.recordingKey,reopen.recordingKey);
  assert.equal(localizedDoc.response.metadata.catalog_resolution.accepted_request.artist,localized.artist);
  assert.equal(localizedDoc.response.metadata.lyric_timing.source,words);
  assert.equal((await call(library,localizedBody)).document.id,localizedDoc.id);
  assert.equal((await call(library,body)).document.id,reopen.id);
  const roundedBody={action:'lyrics',recording:{...recording,duration:272.500}};
  const rounded=(await call(library,roundedBody)).document;
  assert.notEqual(rounded.id,reopen.id);
  assert.equal((await call(library,roundedBody)).document.id,rounded.id);
});

test('an ordinary word-timed fallback saves its canonical hash identity without publishing a shared head',async t=>{
  const {db,store}=await libraryDB();
  t.after(()=>db.close());
  const {service}=setup({accepted:false,measuredFallback:true});
  const library=createSongLibraryService({store,loadLyrics:lyricLoader(service),selectionRevision:SELECTION_REVISION,logger});
  const body={action:'lyrics',recording};
  const first=(await call(library,body)).document;
  assert.equal(first.response.metadata.lyric_timing.source,'netease:25583659:yrc');
  assert.equal(first.canonicalRecordingID,'apple:'+recording.catalog_id);
  assert.equal((await call(library,body)).document.id,first.id);
  const heads=await db.query('SELECT document_id FROM recording_lyric_heads WHERE document_id=$1',[first.id]);
  assert.deepEqual(heads.rows,[]);
});
