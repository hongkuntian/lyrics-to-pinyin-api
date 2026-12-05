# Lyric context annotations

Annotations explain cultural references, idioms, register, literary allusions and
wordplay that a translation may leave implicit. The authenticated Song Library
endpoint accepts an exact lyric document and a learner language. English,
French, Spanish, Simplified Chinese and Traditional Chinese are available for all
eligible source languages. Translation direction settings do not govern this
feature.

When enabled, the first annotation request automatically queues eligible catalog
lyrics for that language. Ordinary lyric and translation requests never submit
annotation work. Private user-selected sources, incomplete lyrics, instrumental
tracks and lyric documents with embedded credits are ineligible for automatic
generation. Existing saved annotations remain readable under normal document
access rules.

## Evidence and publication

A drafting pass proposes up to five notes. An independent pass checks the notes
against the full source and can make up to three completed OpenAI search calls.
Before a generated note can label a source as a direct connection, a separate
check must open or find text on that exact retrieved page and return a
continuous excerpt that names the song and performer. The relationship can
appear in the same sentence or the next when that sentence also names the
performer. The verifier checks that the statement refers to the same recording.
Reviewed artist names can match across scripts. Conflicting edition labels
in brackets or parentheses are rejected, including after a quoted title. Automatic
direct connections are reserved for cultural references and allusions.
That check can make up to three additional web-tool calls.
Notes citing any unconfirmed direct source are omitted, which can yield a saved
empty set. If this check fails with a known cost, independently supported notes
can still publish. Background sources can support notes that stay within what
those sources establish. Every published external URL comes from a completed
search during verification. The backend resolves
Sina's alternate entertainment article route only when the retrieved URL has
the exact mapped date, article ID, port and query. Known search
citation markup is removed from generated prose before validating it. Notes
store a source title, link, evidence role and learner-language description of
the claim it supports. Lyric-only wordplay uses the exact lyrics as evidence.
Background evidence explains a reference. A documented connection to the song
requires direct evidence, or authoritative lyric evidence of an explicit name
alongside authoritative background. Plausible allusions with weaker evidence
are labeled possible.

The backend verifies exact lyric quotes and calculates grapheme ranges for each
occurrence. For generated notes, the backend can remove one pair of model-added
corner brackets when the enclosed text matches the same occurrence verbatim.
Within a line an ambiguous repeated quote anchors to its first
occurrence. Models can use a longer quote to identify a later occurrence. The
backend checks each note and retains valid siblings when a note fails validation.
A completed verification can return an empty set. A malformed nonempty set
with no valid notes fails instead of being published as empty. Future clients
can show the clickable evidence links alongside the relevant explanation.

## Storage and recovery

Postgres stores one set for each immutable lyric document and learner language.
A set carries the published head and its generation state. Its revisions are
immutable. Automatic revisions identify their recipe and retain provider usage
and response IDs. Editorial publication compares the expected current revision
and wins over in-flight automatic generation. An empty editorial revision can
withdraw old notes for a superseded lyric document.

Claims reserve the cost of both model stages and web search through the existing
spend ledger before contacting the provider. Unknown spend holds the reservation
in daily and monthly totals. The ledger records request correlation before each
provider call and retains available stage usage even if the next call fails.
The shared emergency and ordinary dollar ceilings
apply. Annotation work does not consume a learner's Study or translation
allowance. The default limits are 100 attempted jobs per UTC day, 2,000 per UTC
month, four concurrent jobs, and five new sets per account per UTC day.
`LYRICA_CONTEXT_ANNOTATIONS_DAILY` and `LYRICA_CONTEXT_ANNOTATIONS_MONTHLY`
override the global counts. A bounded queue limits outstanding work.

A request starts a due job in the background. The existing daily review schedule
also drains due work and expires abandoned claims, even when the queue is empty.
A known-cost retryable failure can retry twice with a delay. An expired claim
with known spend settles and can retry within the same attempt limit. An interrupted
request with uncertain billing will not be dispatched again automatically.
Provider settings drift and spend exceeding the reservation use the shared
generation pause. The review response reports annotation drain counts separately. An annotation
worker failure also reaches the existing scheduler alert monitor.

## API and operator actions

The `annotations` action accepts `documentID`, `sourceHash`, `language` and an
optional `revisionID`. HTTP 202 with `Retry-After` indicates queued or running work.
A ready payload includes the revision and notes. A matching revision returns
`unchanged`. `unavailable` indicates that the current request cannot start
generation. The API also reports `failed` and `unknown` for operator recovery.
The `capabilities.contextAnnotations` response lists learner languages and
whether new generation is configured.

The `report_annotation` action accepts the same identity, a required
`revisionID`, `noteID` and report detail. It validates the note against the
historical revision. Account deletion removes the report and the account's
link to admitted sets. Shared published content stays available.

Use these commands in `scripts/song-library-admin.js`:

- `annotation-reports` lists recent reports with exact document and note identity.
- `annotation-jobs` shows outstanding jobs and unresolved spend, including held operations for published sets.
- `publish-annotations --apply --annotation-file <path>` compares the exact
  `documentID`, `sourceHash`, `language`, and `expectedRevision` and publishes
  `notes`. Use a null revision for initial publication and an empty array to
  withdraw notes.
- `retry-annotations --apply --annotation-file <path>` requeues a failed or
  obsolete set with exact document and language identity. Specify the
  `expectedRevision` to regenerate an automatic set while retaining its current
  revision until replacement is ready.
- `settle-annotation-spend --apply --id <operation> --actual-usd <amount>`
  records a known billed amount for an uncertain operation. A set with resolved
  spend can then be requeued explicitly.

Apply the checksummed migration before deploying. New deployments leave
generation disabled until `LYRICA_CONTEXT_ANNOTATIONS_ENABLED=1` is configured.
On-demand preparation needs no catalog-wide backfill.
