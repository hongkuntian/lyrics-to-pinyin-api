import {JSONLeaves,responseStream} from './response-stream.js';
import {canonicalJSON} from './spotify-recording.js';
import {modelNames,hasIndependentContext} from './model-context.js';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const prompt=require('./prompt.json'),multilingualPrompt=require('./multilingual-prompt.json'),lexicon=require('./lexicon.json');
import {canonicalTarget,TARGETS} from './languages.js';
import {LibraryError} from './store.js';
import {MODEL,LEGACY_MODEL,modelPolicy} from './model-policy.js';
export {MODEL} from './model-policy.js';
export const LEGACY_RECIPE='song-clause-4-vocal-text-1';
export const RECIPE='song-clause-7-direct-repair';
const fidelity=' Keep personal and place names as names and never translate their meaning, unless the input supplies a verified localized name. Write each name in the script of the target: in a Latin-script target, keep a Latin-script name as spelled and romanize any other name with the usual romanization of its source language (Hanyu Pinyin without tone marks for Chinese, Hepburn for Japanese, Revised Romanization for Korean, the common Latin transliteration for Russian, the Royal Thai General System for Thai), never leaving it in the source script; in Simplified Chinese, keep a name written in Han characters and write every other name in Latin letters, romanized the same way. A place that has an established name in the target language uses that name (Pékin, Kioto, 釜山). Particles and suffixes attached to a name in the source are not part of the name and are left out of it: Korean 이 after a name that ends in a consonant, whether it is the familiar suffix or the subject marker, and vocative 아/야 (하늘이, 하늘이가 and 하늘아 are all Haneul, never Haneuri or Haneura), and Japanese さん, ちゃん or くん unless the target needs the nuance. A possible personal name must not silently become its common-noun dictionary meaning; keep it as a name and note material ambiguity when needed. A word that is also a common noun or a natural thing (sky, star, moon, light, tomorrow) but acts as a person here, laughing, smiling, saying, promising or coming back, is a personal name: keep it as a name in every target, written as above, rather than translating its meaning, unless surrounding lines make the image clearly figurative. Do not invent a gender. When the source does not mark the gender of a person (a pronoun without gender such as Indonesian and Malay dia, or an omitted subject in Japanese, Korean, Thai or Vietnamese) and the name is not one conventionally given to one gender in its language, do not choose a gender in the target: a target with a pronoun that carries no gender uses it (singular they), and a target whose pronouns must be gendered uses a natural construction that needs none (direct speech, an infinitive, a reflexive such as 自己, or no pronoun at all) rather than guessing or repeating the name. Preserve temporal scope precisely: a simple did not is not never, and an absent promise is not proof that no promise was ever made. Do not add universal time claims. Preserve who does what in every clause: never add, drop or swap a subject, speaker or addressee. When the source omits a subject, use the reading the surrounding lines support, usually the lyric voice; never substitute a universal subject such as no one, everyone or someone. In quoted or reported speech (for example Korean -라고/-다고/-냐고 or Japanese と言う), keep the quoted words distinct from the verb of saying and keep each negation on what it negates: I do not say "do not go" is not I say "do not go" and not no one says "go"; a following unnegated line (I say "go") stays affirmative. Keep reported future plans with the person the source names: if a named person says they will come again, that person is the one who comes. Keep deliberately code-switched quoted words when their wording matters, with meaning conveyed by surrounding context. Use idiomatic target-language syntax for possessive questions and elliptical images; do not imitate source word order when it sounds unnatural. A contrastive clause that leaves out the verb of the clause before it (the window waits; as for me, maybe not) keeps that omitted action: translate it as a contrast about that action, not as a separate statement about what the speaker knows or is sure of.';
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
// The name rule names the Chinese script it is for. Traditional Chinese gets the same
// rule under its own name; every other target's request text is unchanged.
const simplifiedNames='in Simplified Chinese, keep a name written in Han characters';
if(!fidelity.includes(simplifiedNames))throw new Error('name_rule_changed');
const fidelityFor=target=>target==='zh-Hant'?fidelity.replace(simplifiedNames,simplifiedNames.replace('Simplified','Traditional')):fidelity;
const unresolvedSource=({unclear})=>`Never replace supplied words with remembered lyrics, guessed
typo corrections or another recording. Preserve what is knowable around a genuinely unreadable
fragment and mark that fragment ${unclear}.`;
const repairSource=({name,unclear})=>`Use the supplied lyric as the source. For translation only, recover an apparent typo or transcription slip when a minimal character-level change has one clearly supported reading, backed by the neighboring lines or a repeated image in this input. Recognition of the song is not evidence. Preserve plausible intentional wording, real names, dialect, poetic images and variant refrains. If more than one reading remains plausible, translate the knowable wording and mark only the unclear fragment ${unclear}. For a visibly missing or masked fragment, such as □□, preserve the known parts of the line. In the ${name} lyric body, replace the literal mask with ${unclear}. Include an uncertain_source note that quotes the entire original sourceText exactly and explains what could not be recovered. When you translate a recovered reading, put the natural translation in the lyric body and add an uncertain_source note. In that note, quote the entire original sourceText exactly and state the original fragment, proposed reading and specific contextual evidence. Treat it as an inference. Never change the supplied source text or its occurrence IDs.`;
export const translationRecipe=target=>canonicalTarget(target)==='en'?RECIPE:'song-multilingual-7-direct-repair';
export function requestBody(doc,target='en',{legacy=false,model=legacy?LEGACY_MODEL:MODEL,directRepair=!legacy}={}) {
  target=canonicalTarget(target);
  const policy=modelPolicy(model);
  if(!policy)throw new LibraryError('generation_configuration_unavailable');
  if(legacy&&target!=='en')throw new LibraryError('generation_configuration_unavailable');
  const language=TARGETS[target];
  const base=target==='en'?prompt.instructions:multilingualPrompt.instructions
    .replaceAll('{{language}}',language.name).replaceAll('{{unclear}}',language.unclear);
  const previous=unresolvedSource(language);
  if(directRepair&&!base.includes(previous))throw new Error('source_uncertainty_rule_changed');
  const instructions=(directRepair?base.replace(previous,repairSource(language)):base)+(legacy?'':fidelityFor(target));
  const ids=doc.structure.occurrences.map(o=>o.sourceID),text=doc.structure.occurrences.map(o=>o.sourceText).join('\n');
  const terms=lexicon.terms.filter(t=>[t.term,...t.variants].some(v=>text.includes(v)));
  const sourceIDs=new Set(terms.flatMap(t=>t.meanings.flatMap(m=>m.sources)));
  const data={...modelNames(doc),
    sourceLanguageLabel:doc.response.song.language,sourceDocument:{version:doc.structure.version,
      speakers:doc.structure.speakers,occurrences:doc.structure.occurrences},verifiedBackground:[],
    lexicalContext:{terms,sources:lexicon.sources.filter(s=>sourceIDs.has(s.id))}};
  return {model,reasoning:{effort:policy.effort},service_tier:'default',max_output_tokens:legacy?16384:32768,store:false,
    instructions,input:[{role:'user',content:JSON.stringify(data)}],text:{format:{
      type:'json_schema',name:'song_fidelity',strict:true,schema:object({
        translations:object(Object.fromEntries(ids.map(id=>[id,{type:'string'}]))),
        sourceNotes:{type:'array',items:object({sourceID:{type:'string',enum:ids},sourceQuote:{type:'string'},
          kind:{type:'string',enum:['uncertain_source','ambiguous_reading']},explanation:{type:'string'}})}
      })}}};
}
// Integer microdollars keep admission comparisons exact.
// Charge input at the more conservative cache-write price even when uncached/cached is cheaper.
export function reservationMicros(body,{batch=false}={}) {
  const policy=modelPolicy(body.model);
  if(!policy)throw new LibraryError('generation_configuration_unavailable');
  const inputTokenUpperBound=Buffer.byteLength(JSON.stringify(body),'utf8')+4096;
  if(inputTokenUpperBound>100_000) throw new LibraryError('source_too_large',422);
  return Math.ceil((inputTokenUpperBound*policy.input+body.max_output_tokens*policy.output)*(batch?0.5:body.service_tier==='fast'?2:1));
}
export function usageMicros(usage,model=MODEL,{batch=false,fast=false}={}) {
  const policy=modelPolicy(model);if(!policy)return null;
  if(!usage||!['input_tokens','output_tokens'].every(k=>Number.isSafeInteger(usage[k])&&usage[k]>=0&&usage[k]<=10_000_000)) return null;
  return Math.ceil((usage.input_tokens*policy.input+usage.output_tokens*policy.output)*(batch?0.5:fast?2:1));
}
export function strictJSON(text) {
  if(typeof text!=='string'||Buffer.byteLength(text)>500_000) throw new LibraryError('invalid_json',502);
  let parsed;try { parsed=JSON.parse(text); } catch { throw new LibraryError('invalid_json',502); }
  // JSON.parse accepts duplicate fields. Scan valid JSON to reject them, including escaped keys.
  let i=0;const ws=()=>{while(/\s/.test(text[i]??'')&&i<text.length)i++;};
  const string=()=>{const start=i++;while(i<text.length){if(text[i]==='\\'){i+=2;continue;}if(text[i++]==='"')break;}return JSON.parse(text.slice(start,i));};
  function value(depth=0) {
    if(depth>20) throw new LibraryError('invalid_json',502);ws();
    if(text[i]==='"'){string();return;}
    if(text[i]==='{') {i++;ws();const keys=new Set();if(text[i]==='}'){i++;return;}
      while(i<text.length){ws();const key=string();if(keys.has(key))throw new LibraryError('duplicate_json_fields',502);keys.add(key);ws();i++;value(depth+1);ws();if(text[i++]==='}')return;}
    } else if(text[i]==='[') {i++;ws();if(text[i]===']'){i++;return;}while(i<text.length){value(depth+1);ws();if(text[i++]===']')return;}}
    else {while(i<text.length&&!/[\s,}\]]/.test(text[i]))i++;}
  }
  value();return parsed;
}
export function parseTranslation(text,doc) {
  const value=strictJSON(text),occurrences=doc.structure.occurrences;
  if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!=='sourceNotes,translations') throw new LibraryError('invalid_response_fields',502);
  const translations=value.translations;
  if(!translations||Array.isArray(translations)||typeof translations!=='object'||Object.keys(translations).length!==occurrences.length||
    occurrences.some(o=>!Object.hasOwn(translations,o.sourceID)||typeof translations[o.sourceID]!=='string'||!translations[o.sourceID].trim()||
      /[\n\r\v\f\u0085\u2028\u2029]/.test(translations[o.sourceID])||translations[o.sourceID].length>4000)) throw new LibraryError('invalid_translation_coverage',502);
  const names=doc.structure.speakers.flatMap(s=>[s.id,s.displayName,s.sourceLabel,...(s.sourceLabel==='合'?['All']:[])]);
  const lines=occurrences.map(o=> {
    const body=translations[o.sourceID];
    if(names.some(name=>body.startsWith(name+':')||body.startsWith(name+'：'))) throw new LibraryError('unexpected_generated_speaker_prefix',502);
    return {sourceID:o.sourceID,lyricText:body,speakerID:o.speakerID,startsTurn:o.startsTurn,
      text:body};
  });
  const sourceNotes=[],rejectedNotes=[];
  const notes=Array.isArray(value.sourceNotes)?value.sourceNotes:[value.sourceNotes];
  for(const note of notes) {
    const source=occurrences.find(o=>o.sourceID===note?.sourceID);
    if(!note||Array.isArray(note)||Object.keys(note).sort().join(',')!=='explanation,kind,sourceID,sourceQuote'||!source||note.sourceQuote!==source.sourceText||
      !['uncertain_source','ambiguous_reading'].includes(note.kind)||typeof note.explanation!=='string'||!note.explanation.trim()||note.explanation.length>2000) {
      rejectedNotes.push({reason:'source_note_evidence_mismatch',note});continue;
    }
    sourceNotes.push(note);
  }
  return {lines,sourceNotes,rejectedNotes};
}
export async function generate(doc,{apiKey,fetchFn=fetch,target='en',generationRequest=null,onLine=null}={}) {
  if(!apiKey) throw new LibraryError('generation_not_configured',503);
  const body=generationRequest??requestBody(doc,target);let response=null,actualMicros=null;
  const fast=body.service_tier==='fast'&&body.model===MODEL;
  const compatible=r=>r?.model===body.model&&(r.service_tier===body.service_tier||fast&&r.service_tier==='default');
  const actualUsage=r=>compatible(r)?usageMicros(r.usage,body.model,{fast:r.service_tier==='fast'}):null;
  if(hasIndependentContext(doc)){
    const options={model:body.model,legacy:body.max_output_tokens===16384};
    const actual=canonicalJSON(fast?{...body,service_tier:'default'}:body);
    // Requests admitted before the repair recipe still carry the exact previous prompt.
    const matchesCurrent=actual===canonicalJSON(requestBody(doc,target,options));
    if(!matchesCurrent&&(!generationRequest||actual!==canonicalJSON(requestBody(doc,target,{...options,directRepair:false}))))
      throw new LibraryError('source_context_unavailable');
  }
  const leaves=onLine?new JSONLeaves((path,value)=>{
    if(path.length!==2||path[0]!=='translations')return;
    const occurrence=doc.structure.occurrences.find(o=>o.sourceID===path[1]);
    if(!occurrence)throw new LibraryError('invalid_translation_coverage',502);
    const names=doc.structure.speakers.flatMap(s=>[s.id,s.displayName,s.sourceLabel,...(s.sourceLabel==='合'?['All']:[])]);
    if(!value.trim()||value.length>4000||/[\n\r\v\f\u0085\u2028\u2029]/.test(value)||names.some(n=>value.startsWith(n+':')||value.startsWith(n+'：')))throw new LibraryError('invalid_translation_coverage',502);
    onLine({sourceID:occurrence.sourceID,lyricText:value});
  }):null;
  try {
    const result=await fetchFn('https://api.openai.com/v1/responses',{method:'POST',
      headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify(onLine?{...body,stream:true}:body),signal:AbortSignal.timeout(270_000)});
    if(onLine){response=await responseStream(result,{onText:delta=>leaves.feed(delta),onResponse:r=>{response=r;actualMicros=actualUsage(r);}});}
    else {
      const text=await result.text();if(Buffer.byteLength(text)>2_000_000) throw new LibraryError('provider_response_too_large',502);
      try {response=JSON.parse(text);}catch{throw new LibraryError('invalid_provider_response',502);}
    }
    if(!result.ok) throw new LibraryError('provider_rejected',502);
    if(!compatible(response)) throw new LibraryError('provider_configuration_changed',502);
    actualMicros=actualUsage(response);
    if(response.status!=='completed') throw new LibraryError('provider_incomplete',502);
    const parts=(response.output??[]).filter(o=>o.type==='message').flatMap(o=>o.content??[]);
    if(parts.some(p=>p.type==='refusal')) throw new LibraryError('provider_refused',422);
    const outputs=parts.filter(p=>p.type==='output_text');
    if(outputs.length!==1) throw new LibraryError('invalid_provider_response',502);
    const content=parseTranslation(outputs[0].text,doc);
    // Saved content remains readable, but newly generated uncertainty must never
    // be silently dropped and presented as a fully supported translation.
    if(content.rejectedNotes.length)throw new LibraryError('invalid_source_evidence',502);
    return {content,actualMicros,response};
  } catch(error) {
    const failure=error instanceof LibraryError?error:new LibraryError('provider_unavailable',502);
    failure.actualMicros=actualMicros;failure.providerResponse=response;throw failure;
  }
}
