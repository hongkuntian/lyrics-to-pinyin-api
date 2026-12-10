// diagnose-song --refresh: the bug route's "refresh the cached server data the
// owner's phone holds" step. It sends production's own song-library request
// with refresh:true for exactly this recording, so it writes what an explicit
// reload from the app writes: this song's lookup claim, library pointer and
// document; for an Apple Music song, the recording head and catalog bindings
// its other storefronts read; the acquisition's response and verified-context
// cache entries; and the shared artist-identity and artist-discovery cache
// entries (and MusicBrainz rate-gate lease) the lookup touches. It is not
// narrowed further on purpose: the point is that the owner's phone then gets
// exactly what a reload would give it.
//
// It refuses unless this checkout is the deployed production commit with no
// tracked changes, so the entry is rebuilt by the code that will serve it.
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {SongLibraryStore} from '../../api/utils/song-library/store.js';
import {database} from '../../api/utils/song-library/database.js';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';
import {isSpotifyRecording} from '../../api/utils/song-library/spotify-recording.js';
import {appSourceVersion,openReadOnlyLibrary,readLibraryState} from './song-diagnosis.mjs';

const OPERATOR={id:'operator-diagnose-song'};

export function refusal({env,head,dirty,deployed}) {
 if(!env.LYRICA_LIBRARY_DATABASE_URL)return 'no library database configured';
 if(!env.LYRICA_CACHE_KV_REST_API_URL||!env.LYRICA_CACHE_KV_REST_API_TOKEN)return 'no response cache configured';
 if(!deployed?.sha)return `the deployed production commit is unknown (${deployed?.error??'no deployment found'})`;
 if(!head||head!==deployed.sha)return `local HEAD ${head?.slice(0,8)??'unknown'} is not the deployed production commit ${deployed.sha.slice(0,8)}; check out ${deployed.sha.slice(0,8)} first`;
 if(dirty)return 'the checkout has tracked changes; production code must rebuild the entry';
 return null;
}

async function libraryDocument(env,recording) {
 const db=await openReadOnlyLibrary(env.LYRICA_LIBRARY_DATABASE_URL);
 try{return (await readLibraryState(recording,{db,stored:[]})).document;}
 finally{await db.close();}
}

export async function refreshProductionEntry(recording,{env,head,dirty,deployed}) {
 const reason=refusal({env,head,dirty,deployed});
 if(reason)return {refreshed:false,reason,recording};
 const before=await libraryDocument(env,recording);
 const pending=new Set(),waitUntilFn=promise=>{const p=Promise.resolve(promise).catch(()=>{});pending.add(p);p.finally(()=>pending.delete(p));};
 // Credentials go to the clients explicitly; nothing reads them from process.env.
 const db=database({LYRICA_LIBRARY_DATABASE_URL:env.LYRICA_LIBRARY_DATABASE_URL});
 const service=createSongLibraryService({
  store:new SongLibraryStore(db),waitUntilFn,
  loadLyrics:lyricLoader(createMusicRomanizeService({redis:createRedisFromEnv(env),waitUntilFn})),
 });
 const body={action:'lyrics',refresh:true,recording,...(isSpotifyRecording(recording)?{lyric_sources_version:appSourceVersion(recording)}:{})};
 const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.statusCode=code;return this;},json(value){this.body=value;return this;},once(){}};
 try {
  await service({method:'POST',headers:{},body,lyricaUser:OPERATOR},res);
  while(pending.size)await Promise.allSettled([...pending]);
 } finally {await db.close?.();}
 const after=await libraryDocument(env,recording);
 const ok=res.statusCode===200&&res.body?.state==='ready';
 return {refreshed:ok,...(ok?{}:{reason:`production answered ${res.statusCode} ${res.body?.code??res.body?.state??''}`.trim()}),
  state:res.body?.state??null,refreshError:res.body?.refreshError??null,recording,before,after};
}
