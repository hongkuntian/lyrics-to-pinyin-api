import {comparedReleaseEvidence} from './artist-alias-recovery.js';
import {agreesWithTimedWords} from './lyric-alignment.js';
import {hasCompleteMeasuredVocalTiming,timingQuality} from './lyric-selection.js';
import {normalizedAlbum,normalizeRecordingText,RecordingMismatchError} from './recording-match.js';

// Catalog search can nominate a few other releases, never authorize a
// recording. Only a fresh ID read can spend a nomination. Kugou has no
// album or singer IDs, so it needs the complete native-name search instead.
export async function compareReleases({api,provider,target,reference,credit,rows,link,identities,qualify,signal,compareUntil}) {
 const artist=credit.catalog.nativeName;
 const query={...target,artist,creditedArtistNames:[artist],creditedArtistIDs:undefined,signal};
 const acceptable=song=>song.source===provider&&comparedReleaseEvidence(song,target,credit);
 const compare=({song,lyrics})=>{
  const evidence=acceptable(song);
  if(!evidence||lyrics?.timingSource?.corroboration)return null;
  const candidate=qualify({...song,artistAliasEvidence:evidence},lyrics);
  if(!candidate||candidate.lyrics.partial||!timingQuality(candidate).usable||!hasCompleteMeasuredVocalTiming(candidate)
    ||!agreesWithTimedWords(reference.lyrics.lines,candidate.lyrics.lines,{lineReference:!evidence.requireExactWords}))return null;
  return candidate;
 };
 if(provider==='kugou') {
  const song=await api.searchSong(artist,target.title,query);
  if(!song)return null;
  // This adapter usually supplies a flat credit. Only the entire, identical
  // printed name can stand for one performer.
  const row={...song,creditedArtistNames:song.creditedArtistNames??[song.artist]};
  return compare({song:row,lyrics:await api.getLyrics(song.id,{...query,song})});
 }
 // When the two catalog labels agree on another album, spend the same
 // comparison budget on discovery and fresh reads. Ignore direct hits.
 if(!rows&&credit.catalog.kind==='comparison-recording') {
  try {
   // NetEase rewrites its returned credit to the search artist on a
   // profile alias hit. Keep the native name on these nominations.
   const search=provider==='netease'?query:target;
   await api.searchSong(search.artist,target.title,{...search,artistSearchNames:[artist],signal,
    providerDeadlineAtMS:compareUntil,onAlternateReleases:found=>{rows=found;}});
  } catch(error) {
   // Providers can nominate other albums before refusing the original.
   if(!(error instanceof RecordingMismatchError))throw error;
  }
  if(signal.aborted||!rows)return null;
 }
 const candidates=rows.filter(acceptable);
 if(!candidates.length)return null;
 const singer=s=>s.creditedArtistIDs[0],mid=s=>s.creditedArtistMIDs?.[0],first=candidates[0];
 const referenceIDs=reference.song.source===provider?reference.song.creditedArtistIDs?.filter(id=>/^[1-9]\d*$/.test(id)):[];
 const claims=identities.filter(v=>v.spotifyArtistID===target.creditedArtistIDs[0])
  .flatMap(v=>(provider==='qq'?v.qqSingerMIDs:v.neteaseArtistIDs)??[]);
 if(claims.some(id=>id!==(provider==='qq'?mid(first):singer(first)))
  ||candidates.some(s=>singer(s)!==singer(first)||mid(s)!==mid(first))
  ||referenceIDs?.length&&!referenceIDs.includes(singer(first))
  ||link&&(link[provider+'ID']!==singer(first)||provider==='qq'&&link.qqMID!==mid(first)
    ||candidates.some(s=>link.catalog.providers[provider].votes.some(v=>v.providerID===String(s.id)))))return null;
 // Rank only after checking the entire family for performer conflicts.
 // Prefer the requested album with a different caption, then a title
 // single, over unrelated compilations. Rank alone never admits a sheet.
 const album=normalizedAlbum(target.album);
 const affinity=s=>{
  const name=normalizedAlbum(s.album);
  return name&&(name.startsWith(album)||album.startsWith(name))?2:name===normalizeRecordingText(s.title)?1:0;
 };
 const rank=(a,b)=>affinity(b)-affinity(a)||Math.abs(a.duration-target.duration)-Math.abs(b.duration-target.duration)
   ||String(a.id).localeCompare(String(b.id),'en',{numeric:true});
 // Compilations can repeat one master under many IDs. If all three
 // reads would try the same clock, sample a second one at equal rank.
 const shortlist=candidates.sort(rank).slice(0,3);
 if(shortlist.length===3&&shortlist.every(s=>s.duration===shortlist[0].duration)) {
  const alternative=candidates.find(s=>s.duration!==shortlist[0].duration&&affinity(s)===affinity(shortlist[2]));
  if(alternative)shortlist[2]=alternative;
 }
 // A fresh read must match its nomination and pass every playback check.
 const matches=await Promise.all(shortlist.map(async row=>{
  const fresh=await api.getRecording(String(row.id),{...query,album:row.album,excludeCovers:true}),s=fresh?.song;
  if(!s||String(s.id)!==String(row.id)||s.source!==provider||s.qqMID!==row.qqMID||s.album!==row.album||s.title!==row.title
   ||row.isrc&&s.isrc!==row.isrc||typeof row.explicit==='boolean'&&s.explicit!==row.explicit
   ||s.artist!==row.artist||s.duration!==row.duration||singer(s)!==singer(row)||mid(s)!==mid(row))throw Error('changed release');
  return compare(fresh);
 }));
 const valid=matches.filter(Boolean);
 if(valid.some(v=>!agreesWithTimedWords(valid[0].lyrics.lines,v.lyrics.lines)))return null;
 return valid[0]??null;
}
