# Contextual Study explanations

`POST /api/song-library` adds an authenticated `explain` action to v1. Existing
lyrics, translation, revision and report contracts remain compatible.

Input fields are strings: `documentID`, `sourceHash`, `translationID`, `sourceID`,
`lower`, `upper`. Offsets are source grapheme offsets with an exclusive upper
bound. Select 1–80 graphemes in one source occurrence. Clients cannot supply
source text, instructions, model, user identity or target language.

The service requires the current accepted English translation. It sends the
immutable whole-song source, selected range and accepted translation to the
GPT-6 Luna model with `xhigh` reasoning and a strict schema. The answer contains `meaning`,
`context`, `grammar`, `uncertainty` and the exact selected `sourceQuote`.
Metadata includes source occurrence/range, document and translation revision,
and recipe `study-occurrence-2`. A line translation or dictionary result is not
substituted for a contextual explanation.

The second recipe clarifies classifier roles and requires ambiguity to remain
consistent across meaning, context and uncertainty. It also separates the lyric
speaker from the real performer. Its cache identity excludes earlier answers.

A new request returns `202 {version:1,state:"preparing"}`. Poll the **same action
and fields** at four-second intervals, with a bounded wait. Ready results return
`200 {version:1,state:"ready",explanation:{...}}`. Failed/unknown requests retain a
stable error and cannot dispatch another paid request. Cached results are shared
across authorized readers; every request still requires authentication and rate
limiting.

Migration `009-study-explanations.sql` extends the existing spending ledger.
Admission shares the settings-row lock, global daily/monthly limits, and combined
per-user translation/explanation attempt limits. A durable cache-key constraint
and queued-to-running claim prevent duplicate dispatch across instances. Unknown
provider usage remains reserved. Explanation spending is included in total spend
and excluded from the separate correction-review allowance. No settings or
allowance is raised by the migration. Original source and translation data are
unchanged.

Deploy the migration before the handler/store update. The new endpoint is used by
the native Study milestone; original clients do not issue this action. Local
cache keys must include document, source hash, translation revision, occurrence,
range, target and recipe. Offline cache reuse is valid only for that exact key.

Validation uses injected provider results, real PostgreSQL semantics through
PGlite, and the response contract: `npm test`. Live language-quality review and
native UI acceptance belong to the Study milestone and are separate from schema
validation. Provider prompts treat lyrics/metadata/translations as untrusted
quoted data, and model output has no write authority over accepted translations.

## Cached line help (additive contract 1)

`explain_line` accepts `documentID`, `sourceHash`, numeric `contractVersion:1`,
`explanationLanguage` (any target tag; the explanation direction policy admits it as
it does for `explain`), the v2 `studyText`, optional `contextTranslation`, and
`manifest:[{id,selection}]`. Each selection uses v2 grapheme ranges/text hashes;
its ID is `w<lower>-<upper>`. Supply 1–32 nonoverlapping selections in ascending
order from one occurrence. The client supplies its actual selectable word ranges;
the model does not choose boundaries. Longer lines use deterministic consecutive
32-selection chunks. Phrase and whole-line singleton requests remain independent.

The response is `batch` rather than `explanation`. It binds document/hash,
translation/context revision, studied layer, recipe `study-line-1` and the exact
manifest. Its `items` contain the selection ID, short `meaning`, `context`,
`uncertainty`, authoritative selected `sourceQuote`, and empty `grammar`. Internal
exact-row evidence is validated per item and removed from the public answer.
Every item must validate before any content is saved. Grounding is an identity
check, not a semantic-quality guarantee.

Line help is the word-help request in every explanation language. English keeps its
original request text and cache key; another language adds one sentence naming the
language to write in and has its own key, so a line explained in French never answers
the same line asked in English. `capabilities.lineHelp.languages` lists the targets.
Phrase and whole-line selections still use `explain`, which reserves 8,192 output
tokens (4,096 until 9 November 2026; a request queued under the earlier budget runs
with the budget it reserved).

The new line recipe uses GPT-6 Luna with `high` reasoning. Meanings describe the
selected part's contribution in its actual construction; they must not force an
independent dictionary gloss onto a fragment. Context explanations stay local
and concise. The existing singleton and song-translation recipes are unchanged.

One line job reserves one provider operation and 2 units of Pro's shared monthly
allowance (a phrase or whole-line `explain` uses 1; see docs/memberships.md). It
uses the existing queued/running/ready/failed/unknown lifecycle; the first
selection is only the row's storage anchor. A batch-specific key and frozen
request contain the complete ordered manifest, so the tapped word cannot create
a second job. `readOnly:true` never reserves work; `resumeOnly:true` can dispatch
an existing queued row, never create one. Unknown or failed work never silently
regenerates or falls back to paid singleton calls. All existing account,
private-source, language-direction, current-context and spending checks apply.
Non-English explanation requests retain their v2 singleton contract.

### Prepare nearby lines

The app's explicit "Prepare nearby lines" action sends each genuinely missing
line as an ordinary `explain_line` request (same manifest, key and cache as a
tapped word) with one shared `nearby:{batchID,size}`: a UUID and the number of
missing lines quoted, 2–5. Lines run one after another because an account
prepares one generation at a time (`user_busy`). The batch is charged once: the
first admitted line reserves 3 units for two lines or 4 for three to five, later
lines of the same batch for the same account reserve none, a line beyond the
declared size is `409 study_batch_complete`, and a different size for the same
batch, a size outside 2–5 or a translated-layer line is `400 invalid_request`. A failed line releases its
units, so the next admitted line of the batch carries the charge. Saved, cached
and joined lines cost nothing and never count toward the size.
