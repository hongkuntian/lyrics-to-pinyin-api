# Multilingual backend checkpoint

The backend retains immutable source documents and existing document-plus-target
translation containers. This checkpoint changes no iOS app files. Legacy requests,
Legacy English requests and cached explanations remain compatible.
The source fingerprint is unchanged.

## Rollout and capabilities

Apply migrations with `node scripts/song-library-admin.js migrate` before deploying
the new handler. Migration 012 adds nullable request snapshots and Study metadata;
legacy workers can continue inserting their previous row shapes. Existing Study rows
remain contract version 1, explanation language `en`, with their original IDs.
The checksum-based migration runner applies it once. Rollback the code if needed;
leave the additive columns in place.

When the owner credential exists only in Vercel, deploy with
`vercel --prod --skip-domain --build-env LYRICA_LIBRARY_MIGRATE_ON_BUILD=1`.
The `vercel-build` hook uses the production credential inside the build environment,
applies the same checksummed migration runner, and logs only migration names.
Multiple function builds coalesce through its transaction advisory lock. Normal
production builds only verify the latest migration receipt and fail if it is absent;
local and preview builds never access the database. The migration flag is a one-build
option, not a persistent project setting. Inspect the build receipt and exercise the
new deployment before `vercel promote <deployment-url>`. No admin endpoint is added.

`POST /api/song-library` with `{"action":"capabilities"}` and the normal bearer
credential returns configured generation directions, known targets, Study limits,
and automatic correction targets. A known target is not a quality certification.
Both generation policies default to `["*:en"]` when no policy is configured.
The initial multilingual beta explicitly applies `evaluation/multilingual/beta-policy.json`. Configuration must be an explicit JSON array of canonical
`source:target` pairs. An empty array disables new work of that kind:

- `LYRICA_TRANSLATION_DIRECTIONS`, e.g. `["*:en","zh:fr","en:zh-Hans"]`
- `LYRICA_EXPLANATION_DIRECTIONS`, e.g. `["*:en","zh:fr","zh-Hans:fr"]`

Use exact
source tags from the document (or the studied translation target); there is no
automatic regional or script stripping on source matching. `*` is explicit broad
admission, retained only for the existing English default unless an operator adds it.
Saved artifacts remain readable when a direction or generation is disabled.
A policy change does not cancel an already claimed provider request.

Known output targets are `en`, `fr`, `es`, `zh-Hans`, and `zh-Hant`. BCP-47 case is
canonicalized. Declared aliases are en-US/GB/CA/AU → en, fr-FR/CA → fr, es-ES/MX → es,
zh-CN/SG → zh-Hans, and zh-TW/HK → zh-Hant. Other unsupported tags are rejected;
`zh` is deliberately ambiguous as an output target. Script does not choose a
pronunciation language. No new pronunciation, source-acquisition, UI localization,
or automatic correction capability is implied by these targets.

The current broad source-language label does not prove every passage is in one
language. This checkpoint therefore adds no server-side same-language suppression
based solely on that label. Source-only Study is available without manufacturing a
translation. A later same-language optimization needs reliable passage evidence,
including mixed-language and script cases.

## Translation contract

`translate` and `current` accept `target`; omission means legacy English. New clients
must send it explicitly. `status` continues using the job ID and returns its bound
target. Translation responses now carry server-assigned `target`, `documentID`,
`sourceHash`, and `notesLanguage`; these are taken from storage, never model output.
`missing` and `unchanged` current responses also identify the requested target and
source. Different targets have independent heads, histories, jobs, and correction
report revisions. Existing accepted content is not regenerated for a new recipe.

```json
{"action":"translate","documentID":"…","sourceHash":"…","target":"fr"}
```

Generation runs directly from the entire original source, preserving occurrence IDs,
speaker ownership, ambiguity, and clause fidelity. New English generation uses `song-clause-5-names-1`; non-English generation uses
`song-multilingual-2`. Both preserve names and temporal negation explicitly. The
legacy English recipe and prompt remain frozen for queued jobs without snapshots.
Target instructions include language and uncertainty marker conventions. Source-note prose uses the translation's target language.
Model schema validity is not evidence of linguistic accuracy.

Each new job persists the exact provider request that was priced at admission.
Workers use that snapshot after a deployment, not the current request builder.
Legacy queued English jobs can use their recognized frozen English recipe; an
unrecognized job without a snapshot fails without a provider call. Spending and
per-user allowances remain shared across targets and Study requests.

## Study v2

The outer API envelope remains `version: 1`. The `explain` action opts into the new
selection contract using `contractVersion: 2`. The legacy flat source selection
remains supported, including explicit `contractVersion: 1`, and retains its cached
identity and English prompt.

Canonical request schema: [study-v2-request.schema.json](../contracts/study-v2-request.schema.json).
Responses: [song-library.schema.json](../contracts/song-library.schema.json).

```json
{
  "action": "explain",
  "contractVersion": 2,
  "documentID": "…",
  "sourceHash": "…",
  "studyText": {
    "layer": "translation",
    "revisionID": "…",
    "occurrenceID": "L0001",
    "target": "zh-Hans"
  },
  "selection": {
    "offsetUnit": "grapheme",
    "ranges": [{"lower": 2, "upper": 4}],
    "textHash": "SHA-256 of exact selected text encoded as UTF-8"
  },
  "explanationLanguage": "en"
}
```

For `original`, omit `studyText.target` and set `studyText.revisionID` to the immutable
**document ID**. Offsets address the occurrence's **lyricText**, excluding performer
prefixes. For `translation`, offsets address that revision's **lyricText**, never
its decorated display `text` or the original source. The server reconstructs the
selection; client text is not accepted. `textHash` is lowercase hex SHA-256 of the
selected graphemes, with no Unicode normalization. Bounds are zero-based, upper
exclusive, integer offsets. Only one contiguous range of 1–80 graphemes containing
letters or numbers is currently supported. Multiple ranges are explicitly rejected,
not widened into a span. Unsupported display transforms must map back to this text
or withhold the Study action.

Original Study may omit translation context entirely, or include
`contextTranslation: {"target":"fr","revisionID":"…"}`. Translation Study already
uses its selected revision and rejects a second context translation. A current-head
check fences every referenced translation before returning cached content or reserving
new work. After a correction, clients must discard/reselect stale translated ranges.

V2 responses add `contractVersion`, `explanationLanguage`, `studyText`, and `selection`.
`translationID` identifies the used revision, or is null for source-only Study.
Cache identity includes exact source, text layer and revision, occurrence, selection,
explanation language, supporting revision, and recipe. Explanation-language changes
never generate translations. Translated-text explanations distinguish translator
wording from original grammar and do not imply those words occur in the recording.

## Verification and remaining app work

`npm test` covers legacy compatibility, language isolation, admitted request recovery,
source-only Study, translated selection, stale revision fences, shared quotas,
migrations, correction reports, rollback, and response schemas. Provider responses
are fixtures; these tests establish behavior, not translation quality.

Shared grapheme fixtures are in `contracts/study-selection-fixtures.json`. Run both
the backend unit suite and `swift scripts/verify-study-graphemes.swift` from this
repository to check the same combining-mark, emoji, Indic, Chinese, and bidirectional
selections. This is a standalone Swift check, not an iOS app build.

Before enabling additional generation directions, evaluate direct translations and
explanations with source-grounded bilingual review, including changed refrains,
agency/negation, uncertainty, mixed-language passages, and untranslated proper names.
Non-English reports persist with their exact revisions but the existing automatic
English correction pipeline refuses them; multilingual correction evaluation is
still required. No new direction is automatically enabled by deployment.

The app now has independent content preferences, target-aware caches and jobs,
late-result fencing, revision-bound selection, separate practice histories, and
translated pronunciation capability. The initial beta also localizes the interface and enables the reviewed content
languages.
Translated text should use meaning alignment, not recording word timing. English
source fixtures here do not certify live English-song acquisition coverage.


## Reproducible multilingual evaluation

`evaluation/multilingual/corpus.json` contains four original, ten-line evaluation
songs in English, French, Spanish and Mandarin. The changed refrain distinguishes
not asking someone to stay from asking them not to stay. Other checks cover speaker
agency, negation, metaphor, uncertainty, proper names and mixed-language passages.
This is a targeted regression corpus, not a representative commercial-song benchmark.

Run `node scripts/evaluate-multilingual.js --live` with an authorized provider key.
The runner uses production whole-song translation and Study request builders,
retains source and output together, and evaluates 12 direct translation directions,
12 original-text explanations and 12 translated-text explanations across all four
output languages. Two workers share a conservative three-dollar reservation ceiling. The runner uses the current production model, recipes, service tier and request limits. No production library,
cache or language policy is written. The output is evidence for bilingual review;
successful JSON never marks a language direction approved.

`LYRICA_EVALUATION_TARGETS` (a JSON array) names the output languages to run instead of
the default four; Traditional Chinese (`zh-Hant`) runs only when named. With named
targets a Chinese song is also translated into and explained in the Chinese target,
the pairs the policy admits for bilingual lyrics and same-language word help.
`LYRICA_EVALUATION_MODE=line` asks for word help by line instead.

When the key is available only inside Vercel, use an **unpromoted** deployment with
`vercel --prod --skip-domain --build-env LYRICA_MULTILINGUAL_EVALUATE_ON_BUILD=1`.
The explicit build flag runs this same corpus once per build container, after the
schema check. The flag is not a persistent project setting. Evaluation failure
fails that build. Inspect its build logs for base64 `multilingual_evaluation_chunk` records,
reassemble each direction in index order to obtain its `multilingual_evaluation_case`,
retain them in ignored artifacts, and review all source/output pairs before changing
language admission. Do not promote an evaluation build as a language release.
Errors log only bounded provider codes/types, never credentials or raw error bodies.
Normal builds perform no evaluation/provider calls.

The September 21 provider-key failure was resolved by the operator. Live evaluations
then exposed proper-name substitution, temporal-negation strengthening and an
incorrect pronoun-gender claim. The current recipes address these errors. See
[MULTILINGUAL_BETA_REVIEW.md](MULTILINGUAL_BETA_REVIEW.md) for reviewed results,
release scope and limitations. The beta admits explicit source/target pairs only;
no new wildcard targets are enabled. Non-English automatic correction remains off.

English Study v1 and v2 keep their existing recipe identities and exact prompts.
Non-English v2 explanations use `study-text-2`, so their grammar improvement cannot
reuse an older explanation cache. Clients validate that language-specific recipe.

## Translation reuse and explicit recovery

Translation identity covers the complete ordered source occurrences, speaker turns,
source language, and song title/artist context. Recording timing, pronunciation,
storefront and source-normalizer version remain independent. Verified bindings
serve the same current revision with the requesting document's ID and source hash;
job aliases coalesce pending work while preserving the v1 client contract. Corrections,
rollback history, reports and translated Study keep the shared revision identity.

Apple and Spotify recording identities remain separate. A narrow saved-translation
bridge can bind their content only when they refer to the same independent lyric
provider/item, one side has a validated independent source capsule, and the complete
current model input agrees: source language, every ordered/repeated occurrence,
speaker semantics, contextual labels and recipe. Embedded JSON is compared
canonically because PostgreSQL JSONB can reorder object keys; source strings and
array order remain exact. A retained generation request must agree too. Different
album context, insufficient provenance and incompatible legacy recipes decline
reuse. The bridge shares the correction head and serves the caller's document/source
references without spending allowance; it never aliases playback, timing corrections,
personal learning records or pending jobs across providers. No schema migration or
automatic generation is needed.

Migration 017 adds reuse bindings and immutable source archives. The build's explicit
production migration route indexes current documents and repairs retired translations
only when a reconstructed or archived source matches the historical SHA-256 hash,
the complete source semantics agree, and the saved output covers every occurrence.
Unproven sources stay deferred. Future source migrations archive the original document
before retirement. No migration generates translations or replaces existing heads.

Migration 018 preserves the logical job ID and records each owner-authorized retry as
a separate spend operation and immutable attempt receipt. Previous charges remain
settled. Unknown costs, active work, stale attempts, disabled generation, and exhausted
user/global allowances prevent admission. Token rotation cannot reset this history.
New translation requests reserve 32,768 output tokens at the current model/effort;
already admitted requests and legacy reconstruction retain their original limits.

Run operator commands with the database/provider credentials loaded through a private
environment file. Both recovery commands default to a dry run:

```sh
node scripts/song-library-admin.js repair-translations
node scripts/song-library-admin.js repair-translations --apply
node scripts/song-library-admin.js retry-translation --id JOB_UUID \
  --expected-attempt 1 --request-key UNIQUE_RECOVERY_KEY \
  --actor OPERATOR --reason 'Known failure; reviewed configuration change'
```

Add `--apply --execute` to that same retry command to admit and execute one attempt.
Repeating its request key is idempotent; a ready/running job never dispatches again.
An admitted queued attempt can be resumed with `run-translation --id JOB_UUID --execute`.
The public API never resets failed jobs or retries paid work automatically.

A refusal before the provider answered (for example an OpenAI project spend limit,
which returned no response within two seconds) leaves the job `unknown` with its
reservation held, and the app shows "Translation needs review". Retrying needs a
known cost. Confirm on the OpenAI usage page that the key spent nothing for those
attempts, then settle them at zero with the owner connection:

1. Settle every such `unknown` job of the account first; `retry-translation` refuses
   (`user_busy`) while the account has any queued, running or unknown translation job
   or Study explanation:
   `UPDATE translation_jobs SET state='failed',accounted_micros=0,cost_final=true WHERE id=$1 AND state='unknown'`.
   The spend trigger settles the attempt's operation at zero and records the spend
   event. `translation_attempt_history` is immutable, so its row for that attempt
   keeps the `unknown` state and reserved amount; the operation and spend events
   hold the settlement. The member's units were already released.
2. Retry one job with the full command above (`--id`, `--expected-attempt 1`,
   `--request-key`, `--actor`, `--reason`). Retrying reserves the member's allowance
   again, as a new attempt would; an account without allowance or entitlement is
   refused and the job stays a settled failure.
3. Dispatch it at once with `--apply --execute` (or `run-translation --id JOB_UUID
   --execute`) when a key for the production project is available. Without
   `--execute` the job stays queued until the user opens that song again; only that
   song's translate request dispatches it. Until then, every new translation and
   Study explanation on that account is refused with `user_busy`, so tell the user
   which song to open, and queue the next job only after this one finishes.

On 19 Dec 2026, after the project's $100 monthly cap had blocked every request
since 13 Dec, all 51 such jobs (all the owner's) were settled at zero. No key for
that project was available locally, so only the three French songs the owner had
just tried were re-queued, one at a time, to run when the owner opened them; the 48
English jobs from 16 Dec were left as settled failures.

Migration 019 keeps the dashboard's song, line and revision views aligned with
verified bindings. Owner rollback through a reused document preserves the original
revision source hash. Job costs include all attempts, and stalled detection uses
the current attempt's admission time. Existing reader permissions and response
columns remain unchanged.
