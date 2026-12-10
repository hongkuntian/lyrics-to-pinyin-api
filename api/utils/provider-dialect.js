import {createHash} from 'node:crypto';
import {PROVIDER_LANGUAGE_EVIDENCE_VERSION} from './provider-language-evidence.js';
import {normalizedAlbum} from './recording-match.js';

// A changeable Mandarin/Cantonese estimate read from the dialect label of the
// lyric source the backend finally selected. It sits beside, and never
// changes, provider-language-evidence-1: that record's mapping, decision,
// semantic hash and cache identity stay as they are. The estimate is a
// fallible declaration about the selected source, not a recording proof.
export const PROVIDER_DIALECT_VERSION='provider-dialect-1';
const dialects=Object.freeze({'国语':'cmn','粤语':'yue'});
const providers=new Set(['qq','kugou']);
const labelNamespaces=new Set(['qq.info.lan.category','kugou.search.language']);
const sha256=/^[a-f0-9]{64}$/;

// selected-source-text-1: SHA-256 over `selected-source-text-1\n`, then each
// row's decimal UTF-8 byte length, `:`, and its unmodified UTF-8 bytes, in
// order (song-library/selected-source.js selectedTextHash; the app's
// SelectedLyricsSource.textHash).
export function sourceTextHash(rows) {
 const hash=createHash('sha256').update('selected-source-text-1\n','utf8');
 for(const row of rows) {
  if(typeof row!=='string')return null;
  const bytes=Buffer.from(row,'utf8');hash.update(`${bytes.length}:`,'utf8');hash.update(bytes);
 }
 return hash.digest('hex');
}
const sameAlbum=(song,target)=>{
 if(typeof song?.album!=='string'||typeof target?.album!=='string')return false;
 const album=normalizedAlbum(song.album);
 return !!album&&album===normalizedAlbum(target.album);
};
const responseTextHash=response=>Array.isArray(response?.lines)?sourceTextHash(response.lines.map(line=>line?.original)):null;
const RESPONSE_LIMIT_BYTES=160_000;
const fits=response=>Buffer.byteLength(JSON.stringify(response))<=RESPONSE_LIMIT_BYTES;
// The provider's dialect labels in an evidence record (QQ 歌曲语种 category,
// Kugou search language).
const evidenceLabels=evidence=>(Array.isArray(evidence?.observations)?evidence.observations:[])
 .filter(row=>labelNamespaces.has(row?.namespace)).map(row=>row.namespace==='qq.info.lan.category'?row.raw?.value:row.raw);
const canonical=value=>Array.isArray(value)?`[${value.map(canonical).join(',')}]`
 :value&&typeof value==='object'?`{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`:JSON.stringify(value)??'null';

// Mandarin and Cantonese wording in a title, `(粤语)`, `(國)`, `- 國語版`.
const yueWording=/粤语|粵語|广东话|廣東話|(?:^|[\s(（[【「\-–—])(?:粤|粵)\s*版?\s*(?:$|[)）\]】」])/u;
const cmnWording=/国语|國語|普通话|普通話|(?:^|[\s(（[【「\-–—])(?:国|國)\s*版?\s*(?:$|[)）\]】」])/u;
export const titleLanguages=title=>typeof title!=='string'?[]:[...(yueWording.test(title.normalize('NFKC'))?['yue']:[]),...(cmnWording.test(title.normalize('NFKC'))?['cmn']:[])];

// Returns the estimate for a final Spotify response, or null.
// - The response's provider_evidence is bound to the selected source (QQ or
//   Kugou), its body is the original slot, and it is usable but unspecific
//   (what 国语 and 粤语 produce under provider-language-evidence-1).
// - Every label observation (QQ 歌曲语种 category, Kugou search language) is
//   exactly 国语 or exactly 粤语, all the same. 纯音乐, 其他, 伴奏, an empty
//   label, any other label, or only QQ's numeric track enum give none.
// - The lyrics are not instrumental.
// - The selected row is on exactly the request's album: nonempty normalized
//   album equality, with no live, soundtrack or other edition allowance
//   (QQ and Kugou alike; Kugou search rows carry no album today, so Kugou
//   gives none). Recording admission keeps its own album rule.
// - A Mandarin or Cantonese marker in the selected source's title or the
//   request title agrees with the label.
export function resolveProviderDialect(response,{song,target}={}) {
 const evidence=response?.metadata?.language_details?.provider_evidence;
 const provider=evidence?.source?.provider,id=evidence?.source?.id;
 if(!evidence||evidence.version!==PROVIDER_LANGUAGE_EVIDENCE_VERSION||!providers.has(provider)||typeof id!=='string'
  ||evidence.decision?.status!=='unspecific'||evidence.body?.track_role!=='original_slot'||!sha256.test(evidence.semantic_sha256??''))return null;
 if(response.song_details?.source!==provider||String(response.song_details?.source_id)!==id||String(response.song?.id)!==id
  ||String(song?.id)!==id||song?.source!==provider)return null;
 if(response.quality?.instrumental===true)return null;
 const labels=evidenceLabels(evidence);
 if(!labels.length||!labels.every(label=>Object.hasOwn(dialects,label))||new Set(labels).size!==1)return null;
 const label=labels[0],language=dialects[label];
 if(!sameAlbum(song,target))return null;
 const marked=[...new Set([...titleLanguages(song.title),...titleLanguages(target?.title)])];
 if(marked.some(value=>value!==language))return null;
 const text=responseTextHash(response);
 if(!text)return null;
 return {version:PROVIDER_DIALECT_VERSION,source:{provider,id},language,label,evidence_sha256:evidence.semantic_sha256,text_sha256:text};
}

// The estimate is valid for this response: its version and shape, its source
// is the response's source, its evidence hash is the response's
// provider_evidence and that evidence declares exactly its label (so a
// refresh that changed the label never pairs one label's estimate with
// another label's evidence), and its text hash is the response's full lines.
export function validProviderDialect(dialect,response) {
 if(!dialect||typeof dialect!=='object'||Array.isArray(dialect)
  ||Object.keys(dialect).sort().join()!=='evidence_sha256,label,language,source,text_sha256,version'
  ||dialect.version!==PROVIDER_DIALECT_VERSION||!Object.hasOwn(dialects,dialect.label)||dialects[dialect.label]!==dialect.language
  ||!dialect.source||typeof dialect.source!=='object'||Object.keys(dialect.source).sort().join()!=='id,provider'
  ||!providers.has(dialect.source.provider)||typeof dialect.source.id!=='string'||!/^[1-9]\d{0,19}$/.test(dialect.source.id)
  ||!sha256.test(dialect.evidence_sha256)||!sha256.test(dialect.text_sha256))return false;
 const evidence=response?.metadata?.language_details?.provider_evidence;
 return response?.song_details?.source===dialect.source.provider&&String(response.song_details.source_id)===dialect.source.id
  &&String(response.song?.id)===dialect.source.id&&evidence?.semantic_sha256===dialect.evidence_sha256
  &&evidence?.source?.provider===dialect.source.provider&&evidence?.source?.id===dialect.source.id
  &&evidenceLabels(evidence).length>0&&evidenceLabels(evidence).every(label=>label===dialect.label)
  &&responseTextHash(response)===dialect.text_sha256;
}

// A request pointer stores the estimate together with the provider evidence of
// the acquisition that produced it (request_evidence.providerDialect and
// .providerEvidence). The immutable document keeps the evidence of its first
// acquisition, which may carry no label at all (documents saved on main), so
// a pointer serves its own pair: the document's response with the pair's
// evidence in place of the document's, and the estimate beside it. The pair
// applies only to the same analysed text: the pair's evidence names the
// document's source and has the document's own evidence body (slot, field,
// format, text hash, scripts), and the estimate is valid for the result.
// Returns the served response, or null when the pair does not apply.
// A pointer estimate saved without its evidence is checked against the
// document's own evidence.
function pairedResponse(response,pair) {
 const dialect=pair?.providerDialect,evidence=pair?.providerEvidence;
 if(dialect===undefined)return null;
 const details=response?.metadata?.language_details;
 if(!details||typeof details!=='object')return null;
 const own=details.provider_evidence;
 let served=response;
 if(evidence!==undefined) {
  if(!evidence||typeof evidence!=='object'||!own||typeof own!=='object'||evidence.version!==own.version
   ||canonical(evidence.source)!==canonical(own.source)||canonical(evidence.body)!==canonical(own.body))return null;
  served={...response,metadata:{...response.metadata,language_details:{...details,provider_evidence:evidence}}};
 }
 if(!validProviderDialect(dialect,served))return null;
 const value=withProviderDialect(served,dialect);
 return value===served?null:value;
}
export const validProviderDialectPair=(pair,response)=>pairedResponse(response,pair)!==null;
// Whether two pointer evidences hold the same dialect pair. A stored pair
// comes back from jsonb with its object keys reordered, so the comparison is
// canonical: an unchanged pair never needs a save.
const pairKey=evidence=>canonical([evidence?.providerDialect??null,evidence?.providerEvidence??null]);
export const sameProviderDialectPair=(a,b)=>pairKey(a)===pairKey(b);
// The response a pointer read serves: with the pointer's pair, or the
// document's response unchanged (and without any estimate).
export function servedProviderDialect(response,pair) {
 const bare=withoutProviderDialect(response).response;
 return pairedResponse(bare,pair)??bare;
}
// The pair a document's request pointer stores for this acquisition's
// response, or undefined when the response carries no valid estimate.
export function providerDialectPair(response) {
 const dialect=response?.metadata?.language_details?.provider_dialect;
 if(dialect===undefined||!validProviderDialect(dialect,response))return undefined;
 return {providerDialect:dialect,providerEvidence:response.metadata.language_details.provider_evidence};
}
// A readable (progressive) frame carries an estimate only while it is valid
// for that frame's own source, provider evidence and text; otherwise the
// frame is published without it. The final frame decides.
export function readableProviderDialect(response) {
 const dialect=response?.metadata?.language_details?.provider_dialect;
 if(dialect===undefined||validProviderDialect(dialect,response))return response;
 return withoutProviderDialect(response).response;
}

// A copy of the response carrying the estimate. The original object (which
// may already have been published early) is left untouched. An estimate that
// would cross the durable response limit is left out.
export function withProviderDialect(response,dialect) {
 const details=response?.metadata?.language_details;
 if(!dialect||!details||typeof details!=='object')return response;
 const value={...response,metadata:{...response.metadata,language_details:{...details,provider_dialect:dialect}}};
 return fits(value)?value:response;
}
// The response without an estimate, and the estimate it carried.
export function withoutProviderDialect(response) {
 const details=response?.metadata?.language_details;
 if(!details||typeof details!=='object'||!Object.hasOwn(details,'provider_dialect'))return {response,dialect:undefined};
 const {provider_dialect:dialect,...rest}=details;
 return {response:{...response,metadata:{...response.metadata,language_details:rest}},dialect};
}
