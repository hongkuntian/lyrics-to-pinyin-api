import {preparedInputs} from './prepared-edition.js';
import {artifact} from '../../api/utils/prepared-editions/core.js';
import {canonicalJSON} from '../../api/utils/song-library/spotify-recording.js';
import {digest} from '../../api/utils/song-library/store.js';
import {prepareLicensedReading} from '../../api/utils/prepared-editions/licensed-reading.js';

export function licensedReadingFixture(recordingHash='a'.repeat(64),{provisional=false}={}){
 const {doc,translations,manifest,studyArtifacts,spec}=preparedInputs();
 const {lyric_timing,...metadata}=doc.response.metadata;
 const document=JSON.parse(JSON.stringify({...doc,response:{...doc.response,metadata,quality:{synced:false},
  lines:doc.response.lines.map(({timestamp,vocalTiming,...line})=>line)}}));
 const songID='licensed-test';
 const ready={complete:true,sourceHash:document.sourceHash,translations,manifest:provisional?{...manifest,rows:[]}:manifest,artifacts:studyArtifacts};
 return prepareLicensedReading({document,recordingHash,ready,spec:{songID,recordingHash,sourceArtifactID:artifact('document',document).id,
  studyManifestID:artifact('manifest',ready.manifest).id,reviewedReadingHash:digest(canonicalJSON(ready)),parityReference:'test fixture',
  rights:{...spec.rights,source:{provider:'independent',itemID:songID}},
  recordingEvidence:{reference:'test recording',reviewer:'test'}
 }});
}
