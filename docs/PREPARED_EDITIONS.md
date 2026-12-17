# Offline prepared editions

Additive song-library actions and exact wire examples are in [the wire contract](prepared-editions-wire-draft.md). Native inspector selectors are in [the manifest contract](prepared-inspector-manifest.md). Listener paths accept only server-owned edition/artifact IDs and exact Apple variants or verified Spotify counterparts. They never call generation, first-open unlock, source search, Spotify or playback analytics. Existing guest sessions and the 60/minute account read limit remain active. No source grants are inferred from an Apple storefront or curator market. Runtime currently has **no verified territory resolver**, so only explicitly worldwide publications can be served. Territory-specific candidates remain unavailable until an independently accepted server-side evidence source is implemented.

## Current qualification

On 13 December 2026 the owner confirmed Lyrica can share the prepared content for these **46 recordings / 92 Apple variants** under ordinary playback source rules (app decisions ONB-D25 and ONB-D26). The final pool replaces the incomplete “Pour un flirt” edition with “La grenade”. Keep the [prior source review](prepared-editions-source-review.md) as historical evidence. There is no separate license record or listening pass for this release.

The private import uses `rights.policy = "onboarding-46"`, `reference = "ONB-D25"`, `reviewer = "owner"`, `sharingConfirmed = true`, the exact provider and item, worldwide availability, empty territories and null expiry. The owner specified no end date. The catalog digest limits this route to the reviewed pool. Each entry in `onboarding-pins.js` pairs the reviewed document artifact ID with the native manifest artifact ID. Validate both against the private import, including both Apple storefronts and both uses. The document digest covers the provider item, recording, source text and timing. The manifest digest covers the translation revisions and every original and translated word selection. Verify the exact sets against the app before publishing. Any change to either artifact requires a new review. Keep five-minute online grants and withdrawal checks. Use the SHA-256 of the recording review for `recordingEvidence.reference`, set `listeningVerified = false` and verify full measured timing, aliases and document bindings. Use the native selector evidence digest for `parityReference`. Verify all five translation targets and all native word batches, including the translated words. Standalone character and whole-line explanations are optional. Retain protected evidence outside Git. The default offline acquisition and independent reading requirements below still apply to other work.

## Offline workflow

All source content, jobs, reviews and resulting bundles go in an owner-only directory outside Git (for example `artifacts/prepared/<campaign>/`). Commands write new outputs exclusively with mode 0600; they never overwrite a receipt. Do not upload these artifacts to static public hosting. The reviewed JSON bundle is a static publication input; production serving is through authenticated, grant-checked DB reads only.

1. `node scripts/prepared-editions.mjs inventory --output <inventory.json>` enumerates all pool identities with visible qualification gaps. This is manifest-only and makes no network calls.
2. Record a trusted spec: `songID`, independent `display:{title,artist,duration}`, `documentVariant`, exact `variants`, `uses:['read','play']`, `rights`, `recordingEvidence`, `parityReference`. Rights include an evidence `reference`, `reviewer`, exact `source:{provider,itemID}`, explicit `acquisition`, `derivatives`, `persistentServing`, `worldwide`, `territories` (ISO uppercase), and `expiresAt`. `acquisitionReview:{reference,selectionRevision,allOrdinaryProviderPathsApproved:true}` must explicitly review every source path of the current ordinary loader before acquisition. Never set these booleans merely because an endpoint works. recordingEvidence additionally binds `documentID`, `sourceHash`, and exact `variants` to its review `reference` and `reviewer`; `timingVerified` and `listeningVerified` must be true only after review. Independent recording review must verify each alias, source edition, full word timing and a listening pass. Preserve attribution and source/provider revision in the document.
3. `… acquire --spec <spec.json> --output <acquired.json>` invokes the current ordinary recording loader with server-owned pool metadata. It refuses absent/expired permissions before network access and checks the returned provider/item scope and optional expectedSourceHash. This is working acquisition, not fixture admission. Network/source instability remains a failure, never a paid fallback.
4. `… plan --input <acquired.json> --stage translations --output <translation-plan.json>` compiles existing translation requests for all five targets. A genuinely identical language serves the original through an explicit UUID identity translation; Chinese script conversion remains a translation unless the source has that exact canonical tag. Current environment direction policy is enforced. Missing directions remain visible gaps for the content-language owner.
5. `… price --input <translation-plan.json> --pilot-usage <usage.json> --output <price.json>` uses measured `{input_tokens,output_tokens}` and configured model rates. It gives exact unique work count, measured estimate and conservative byte/output-token reservation. Do not represent an absent commercial pilot as a measured estimate. Use representative pilot samples per stage/size class when pricing a campaign; retain their provenance. The implementation permits zero automatic retries (the generic engine supports at most two known-safe retries, but production adapters deliberately use zero).
6. Review the exact plan and USD ceiling **before** `… run --spec <acquired.json> --input <translation-plan.json> --review <review.json> --job <checkpoint.json> --database-config-file <owner-config>`. Review fields: `{reviewer,reference,planID,currency:'USD',retryAllowance:0,ceilingMicros}`. Provider key is `OPENAI_API_KEY` in a private environment, never a command argument. The whole approved ceiling is reserved against existing daily/monthly/emergency generation budgets before the first request. Ordinary admission sees that reservation. DB task claims and local fsynced checkpoints prevent duplicate spending across restarts or machines. Unknown outcomes retain the entire budget hold and stop; reconcile manually with provider evidence. Never delete a checkpoint to retry paid work.
7. `… finish-translations --spec <acquired.json> --input <translation-plan.json> --job <checkpoint.json> --output <translations.json>` creates accepted, content-bound UUID revisions. Export the real native inspector manifest `{version,documentID,sourceHash,requests}` using the app worker's native exporter for each offered original/translated occurrence. Identity/redundant translation layers omitted by the real inspector are omitted from help preparation; all five translation revision descriptors remain. `… plan --input <acquired.json> --stage study --translations <translations.json> --native-manifest <native-export.json> --output <study-plan.json>` compiles original source-only contexts plus translated exact-target/revision contexts. All five explanation languages are independent. Use `--provisional` explicitly for an Intl-based pricing enumeration. The CLI otherwise requires `--native-manifest` (legacy `--native-rows` accepts the same request-only object). Provisional rows manifests are rejected by execution, finalization and static publication, even with a pricing review; they never authorize spending.
8. Repeat price/review/run for the exact Study plan. Study review additionally binds `nativeManifestHash` to the manifest artifact ID (SHA-256 of canonical `{kind:'manifest',selector:{},content:manifest}`). Words batch in <=32 nonoverlapping legal selections per occurrence; characters/whole lines are finite singleton actions. There is no optional translation matrix. `… finish-edition --spec <acquired.json> --input <study-plan.json> --translations <translations.json> --job <checkpoint.json> --output <bundle.json>` requires every requested artifact, five target translations, native parity reference and complete measured vocal coverage. No incomplete edition is advertised.
9. `… validate --input <bundle.json>` performs the same publication checks. Coordinate exact wire freeze, permissions, parity/listening and pilot status with Root before promotion. `… publish --input <bundle.json> --database-config-file <owner-config> [--expected-head <global-generation>] [--expected-generation <edition-generation>]` applies an atomic compare-and-swap. First publish expects an empty head; subsequent publish must pin the current global head. Replacing a mapped source withdraws all former overlapping editions in the same transaction. Runtime credentials have SELECT only.
10. `… withdraw --edition-id <id> --generation <current> --database-config-file <owner-config>` advances the publication generation and retains exact-variant tombstones. A previous grant/translation/pool membership never authorizes later reads. `… status --database-config-file <owner-config>` records current generations and budget holds without protected content or credentials.

A SIGKILL leaves a `.lock` file deliberately. Confirm the worker is dead before removing that lock; resume converts a persisted running attempt to unknown, never a provider retry. DB submitted/unknown attempts also prevent replay if local files are lost. Ready results are reusable. There is no listener, cron or HTTP publisher. Withdrawal is observed by online renewal; this backend adds no push notification service.

## Independently licensed readings

A licensed reading is a separate edition with a stable `licensed-…` slug and a SHA-256 digest of the reviewed reference recording. It serves an untimed document and prepared Study content. The reference audio stays offline. The edition carries its source and recording credits and has no catalog variants or play grant.

1. Retain the exact reference recording, documented text and recording rights, credited untimed source document, and reviewed completed reading artifacts. Use the native inspector manifest generated from that document and its translation revisions. If source wording or the credited document changes, export and review it again.
2. Supply a spec with `songID`, `recordingHash`, `sourceArtifactID`, `studyManifestID`, `reviewedReadingHash`, `parityReference`, `rights`, and `recordingEvidence:{reference,reviewer}`. Set `rights.source` to `{provider:"independent",itemID:<songID>}`. Compute the two artifact IDs with the standard canonical artifact hash, using kinds `document` and `manifest` and an empty selector. Use the SHA-256 of the canonical completed-reading JSON for `reviewedReadingHash`. Bind the recording digest to the exact reviewed audio file.
3. Run `node scripts/prepared-editions.mjs prepare-licensed --input <completed-reading.json> --document <document.json> --recording-file <audio> --spec <spec.json> --output <bundle.json>`. This local compilation verifies the file digest, validates coverage and the reviewed readings, and binds the prepared revisions to the licensed document without generating new content.
4. Validate and publish using the same `validate`, `status`, `publish` and `withdraw` commands above. A replacement under the same slug withdraws the superseded edition atomically. Open `lyrica://reading/<songID>` in Lyrica. The authenticated `prepared_reading` action returns its current online read grant; subsequent grant and artifact requests also pin the slug, edition and generation without a variant.

## Migration and release

Migration 041 adds private publication tables and offline budget reservations and extends the existing spend-total view without altering old API contracts. Runtime gets SELECT on publication tables, no publication or generation-budget writes. Owner-only config is the existing `~/.config/lyrica/credentials/backend-admin/migration.json`. Run `… migration-plan --database-config-file <owner-config> --output <plan.json>`, review the complete pending name/digest list, then `… migrate --database-config-file <owner-config> --migration-plan <plan.json>`. This uses the existing bounded checksummed migration lock. Keep `LYRICA_LIBRARY_MIGRATE_ON_BUILD=0`; production build verifies 041 before promotion. Migration 047 adds `prepared_edition_indexes` with runtime SELECT only; the build requires it, so apply it and run `index` before pushing code that reads it. Roll back code if needed; do not drop tables, generations, tombstones or spend holds.

## Billing QA reuse

Both deployments run the same backend. Configure `LYRICA_SHARED_PREPARED_TOKEN` on the production publisher and on the Sandbox QA reader using the same randomly generated 32-byte hex secret. Set `LYRICA_SHARED_PREPARED_URL` on QA to the publisher HTTPS URL ending in `/api/shared-prepared-content`. Keep QA’s database credentials scoped to QA. The publisher answers only the prepared read actions and applies the normal current-publication, exact-variant and worldwide rights rules. Its response is private and never cacheable. The authenticated QA song library queries its local prepared store first and uses the publisher for missing editions. A local withdrawal stays authoritative. Unpublished cache entries and user-generated material are excluded from the interface. QA generation remains local.

A client retaining the validated artifact index for the exact edition and publication
generation may send `reuseArtifacts: true` on `prepared_grant`. The response then
contains the newly validated grant and `artifactsUnchanged: true`, not the index.
Rights, variant matching and withdrawal are checked online before renewal. Initial
requests and old clients still get an index: the full one, or the compact one below
when they ask for it. The opt-in does not change
stored selectors, artifact IDs or publication data.

## Compact first-open listing

A first-open `prepared_lookup`, `prepared_reading` or `prepared_grant` may send
`artifactIndex: "action-sha256-1"`. The ready reply then carries
`artifactIndex: {format, count, entries, translations}` in place of `artifacts`.

- `entries` is base64 of `count` 64-byte records in publication order. Each record
  is the action key, then the 32-byte artifact ID. The action key is the SHA-256 of
  canonical JSON `{kind, selector}`: the same request identity the manifest coverage
  check uses. The app computes the key for the action it wants and looks up the ID.
- `translations` keeps the five translation descriptors whole, because Study lists
  them by target.

The listing is stored once per edition in `prepared_edition_indexes` (migration 047),
written in the publish transaction. The read is one round trip that transfers the
stored row instead of the descriptor projection, so the Neon read shrinks as well as
the reply. For the 46-edition pool the median first open reads about 96 KB instead
of 1.7 MB, and the reply shrinks from about 1.6 MB to 95 KB raw and from 191 KB
to 72 KB with gzip. Under brotli the reply stays about 71 KB either way: the
random IDs are already the bulk of what brotli sends. Before serving a row the
server checks it against the edition: the edition ID over the listed IDs, each
translation under its own key, and the document and manifest present. A missing row, a row that fails the check, or a database without
the table gets the full `artifacts` listing in the same reply. An edition the app
would refuse in full (repeated actions, unknown selector fields, a missing target or
original word language) never gets a row, nor does one with a selector the app
would re-encode differently (a null or an unknown nested field).

- Without the opt-in every reply is unchanged.
- `artifactIndex` cannot be combined with `reuseArtifacts`; renewals stay lean.
- A server that predates the opt-in answers `invalid_request`. The app and the
  Sandbox shared reader then ask once more in full. No other refusal is retried:
  withdrawal, generation, variant and rights denials are final.
- Every grant check runs before a listing is returned.

Rollout: apply 047 with the migration plan above, then run
`node scripts/prepared-editions.mjs index --database-config-file <owner-config>` to
write rows for editions published before it. It reads each edition's descriptors
once and prints which editions were indexed and which keep the full listing. Rolling
back code leaves the table unused.

To measure, run `node scripts/measure-prepared-listings.mjs --inputs <bundle-paths.json>
--output <report.json>`. It publishes the private bundles into an in-memory Postgres,
reports the bytes each listing reads from the database and sends (raw, gzip and
brotli), and checks that both listings resolve every action to the same ID. Its
`--corpus` output contains protected selectors: keep it with the private bundles.
