# Lyric context annotations

Each set belongs to an immutable lyric document, its source hash, and a
learner-facing text language. A note can anchor across multiple occurrences.
Anchors are grapheme ranges into the original lyric body. The backend validates
the model's exact quote against stored source text and computes the ranges.
The API admits each existing explanation target for every supported lyric source
language. It generates the requested target on demand. Existing ordinary lyric
requests default to English; an optional annotationLanguage selects another target.
Reading another language's annotation set does not require a translation.

## Generation and evidence

Song-library lyrics requests schedule work in the background after resolving
accepted complete lyrics. The authenticated annotations read also schedules
missing or pending content automatically. Source-selected documents are
access-controlled and only schedule through the annotations read. Drafting and
independent evidence verification use the same song context. Verification may
invoke up to three OpenAI search tool calls. Actual retrieved citations are
required for external claims. The response stores the title, URL, claim, and
evidence role for each source. Lyric-only wordplay can use the verified spans as
evidence. Links from search output must be displayed prominently and be clickable
when a client adds presentation. The response does not embed remote HTML.

The verifier distinguishes a documented reference from a possible connection
to a song. A successful result can be empty. Bad anchors, fabricated citations,
language errors detected by the output guard, and incomplete provider replies
cannot publish a result. Automatic checks are model and source checks, not
a guarantee of literary intent or a substitute for reports and correction.

## Storage and operation

Postgres stores one durable set and one job per source and target, separate
from translation snapshots. Immutable revisions identify the published payload.
A background worker claims jobs atomically. Eligible queued work can also be
recovered by the existing daily review route. Running attempts that outlast
the execution window become unknown and are not resubmitted automatically.
Provider 429 and 5xx responses can use up to two delayed retries. Each claim
counts toward the backend's separate limits and reserves against the existing
library and emergency dollar ceilings before dispatch. Provider usage is settled
conservatively when known. Uncertain charges retain the reservation.
Automatic work does not consume Pro allowances or acquire a listener's Study
generation slot. The global library generation switch also gates new attempts.

LYRICA_CONTEXT_ANNOTATIONS_ENABLED=0 pauses generation. The default maximum
is 100 attempts per UTC day, 2,000 per UTC month and four active workers across
instances. LYRICA_CONTEXT_ANNOTATIONS_DAILY and LYRICA_CONTEXT_ANNOTATIONS_MONTHLY
override the defaults. These operation caps apply in addition to the library dollar budget.

The annotations action takes documentID, sourceHash, language and optional
revisionID. It returns annotationResult with identity, state and, when ready,
a revision and notes. Ready with an empty notes array is distinct from missing.
The report_annotation action takes the same identity, a required revisionID,
noteID and detail. It validates the reported note against the historical
revision. Report detail is removed on account deletion. Other clients can
continue using the original song library actions.

For an editorial correction or withdrawal, call song-library-admin.js
publish-annotations with --apply and --annotation-file. The file contains
documentID, sourceHash, language, expectedRevision (null for first publication),
and notes. An empty set withdraws the current notes. The compare-and-swap
protects concurrent changes, and a late worker cannot replace an editorial head.
Use annotation-reports to list recent reports. Retry a failed or obsolete job
with retry-annotations, passing the exact documentID, sourceHash and language
in --annotation-file. Unknown attempts are kept separate for operator review.

Apply the checksummed migration before deploying. No catalog-wide backfill
is needed for automatic generation on demand. Read-only prepared editions keep
their existing publication and serving contract.
