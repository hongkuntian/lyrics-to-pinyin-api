import {buildArtistIdentityEvidence} from './artist-alias-recovery.js';
import {missingRecordingCredit,missingRelease,tightClock} from './catalog-artist.js';
import {normalizeRecordingText as norm,normalizedAlbum,recordingScore,sameReleaseLabel,spotifyGateFailure} from './recording-match.js';
import {parseRecordingTitle} from './recording-title.js';
import {needsCompletenessDiscovery} from './lyric-completeness.js';

// The picker's title + artist page can expose an ID hidden by the automatic
// search. A search spelling is never a credential, even on a warm instance.
export async function recoverMissingRecording({api,provider,target,credit,link,name,readIdentities,signal,qualify}) {
 const parsed=parseRecordingTitle(target.title,{themeSuffix:true});
 if(!parsed.title||parsed.guests.length||parsed.malformedAnnotations||parsed.descriptions.length>1)return null;
 // An unfamiliar parenthetical on a soundtrack is only a search hint.
 // The fresh QQ detail must restore the complete played title verbatim
 // under normalization. Do not strip it from the admission request.
 const short=provider==='qq'&&!parsed.descriptions.length&&parsed.title.match(/^([^()]+)\s*\(《[^《》()]+》[^()]+曲\)$/u)?.[1]?.trim();
 const query=(short||parsed.title)+' '+name;
 const rows=provider==='qq'?await api.searchLyrics(query,{signal}):await api.searchArtistReleases(query,{signal});
 signal.throwIfAborted();
 const title=v=>typeof v==='string'&&[target.title,parsed.title].some(t=>norm(v)===norm(t));
 // QQ labels may number an episode or place a soundtrack's medium
 // differently (sameReleaseLabel); NetEase keeps the exact album.
 const matches=s=>title(s.title)&&(provider==='qq'?sameReleaseLabel(s,target):normalizedAlbum(s.album)===normalizedAlbum(target.album))
  &&tightClock({...s,source:provider},target)&&!spotifyGateFailure(s,target);
 // Do not choose between namesakes, editions or duplicate provider IDs
 // by page order. One detail read per provider, with the original clock.
 const found=rows.filter(s=>matches(s)||short&&norm(s.title)===norm(short)&&matches({...s,title:target.title}));
 if(found.length!==1)return null;
 const [row]=found;
 if(!row.artist||norm(row.artist)!==norm(name)||row.creditedArtistNames?.length!==1||row.creditedArtistNames[0]!==row.artist
  ||row.creditedArtistIDs?.length!==1||!row.creditedArtistIDs[0]||!row.id
  ||provider==='qq'&&(!row.qqMID||!row.creditedArtistMIDs?.[0]))return null;
 const proof=credit&&missingRecordingCredit(credit,target);
 if(link&&(link[provider+'ID']!==row.creditedArtistIDs[0]||provider==='qq'&&link.qqMID!==row.creditedArtistMIDs[0]))return null;
 const snapshots=await readIdentities({signal});
 if(!proof&&!link&&!snapshots.length)return null;
 // The provider reads its own item, checks its own edition/cover and
 // sheet labels. Rebuild admission against the untouched request below.
 const fresh=await api.getRecording(String(row.id),{...target,title:short?target.title:row.title,artist:row.artist,creditedArtistNames:[row.artist],
  creditedArtistIDs:undefined,excludeCovers:true,signal});
 signal.throwIfAborted();
 const s=fresh?.song;
 if(!s||s.source!==provider||String(s.id)!==String(row.id)||s.qqMID!==row.qqMID||s.duration!==row.duration
  ||s.album!==row.album||s.artist!==row.artist||s.creditedArtistNames?.length!==1||s.creditedArtistNames[0]!==row.artist
  ||s.creditedArtistIDs?.[0]!==row.creditedArtistIDs[0]||s.creditedArtistMIDs?.[0]!==row.creditedArtistMIDs?.[0]
  ||!matches(s)||!missingRelease(s,target)||row.title!==s.title&&!(provider==='qq'&&norm(row.title)===norm(short||parsed.title)&&norm(s.title)===norm(target.title))
  ||row.subtitle&&row.subtitle!==s.subtitle||row.isrc&&s.isrc!==row.isrc||typeof row.explicit==='boolean'&&s.explicit!==row.explicit
  ||s.artistAliasEvidence||fresh.lyrics?.timingSource?.corroboration)return null;
 const performers=[{name:s.artist,id:s.creditedArtistIDs[0],mid:s.creditedArtistMIDs?.[0]}];
 const evidence=buildArtistIdentityEvidence(s,performers,target,new Map(),[...snapshots,...[link??proof].filter(Boolean)]);
 if(!evidence)return null;
 const song={...s,artistAliasEvidence:evidence};
 if(recordingScore(song,target)<0)return null;
 const result=qualify(song,fresh.lyrics);
 return result&&!result.lyrics.partial&&!result.lyrics.instrumental&&!needsCompletenessDiscovery(result)?result:null;
}
