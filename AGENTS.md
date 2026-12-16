# Agent Workflow

## Goal
Keep this backend safe for agent-first iteration with deterministic tests and stable API contracts.

Lyrica is prerelease. The app–backend API, stored library data and caches keep no backward
compatibility: change the app and the backend together, migrate or reset stored data instead of
carrying old shapes, and say in the report what an installed build loses.

## Required Commands
- Sync + install: `git pull --rebase && npm ci`
  - `node_modules` is tracked. After `npm ci --ignore-scripts`, run
    `git checkout -- node_modules/esbuild/bin/esbuild` so the tree stays clean.
- Full hermetic gate: `npm test`
- Unit only: `npm run test:unit`
- Integration only: `npm run test:integration`
- Contract only: `npm run test:contract`
- Live smoke (non-blocking): `npm run test:live`

## Song reports
- `node scripts/diagnose-song.mjs <Apple Music or Spotify link>` shows the recording identity,
  every provider candidate, why each was admitted or rejected, the selection rule at each step,
  the production cache state and what the app gets. It is read-only. `--json` is for agents;
  `--help` lists the options (App Remote, ISRC, account storefront, an exact request file,
  manual metadata).
- `--add-case --report "<what the owner saw>" --reported-on YYYY-MM-DD --expect <outcome>` makes
  the song a permanent case: a row in `docs/research/reported-song-corpus.json` and a redacted
  provider recording in `tests/fixtures/provider-cassettes/`. `npm test` replays every case with no
  network. A case whose live result misses its expectation is recorded `open` (a todo) until the
  fix lands; remove `open` in the fix's commit. Record while providers answer: a recording keeps
  a provider's outage and its replay reproduces it, so when `--add-case` or `--record` lists
  provider failures it recorded, re-record once that provider is back.
- Record a new report before fixing it: `--add-case --failing` from a clean checkout of the
  deployed production commit (it refuses anything else). The row names that recording
  `failingCassette` (under `tests/fixtures/provider-cassettes/failing/`) and the production commit
  deployed when it was recorded `failingCommit`. To redo it before committing (a provider was
  down, or the expectation was too loose), restore the corpus with `git restore --staged
  --worktree docs/research/reported-song-corpus.json` and run it again; a committed failing
  recording is never replaced. A later `--add-case` re-records only the
  case's `cassette`. Once the fix is on `origin/main`, name it in a follow-up commit with
  `--fix-commit <sha> --case-id <caseID>` (`fixCommit`). That checks the commit is published and
  follows the failing one, not that it is the fix: you name it. A retrospective then replays the
  failure at the fix's parent and the fixed result at the fix. A new report on a case that is
  closed or already has a failing recording is a new case (`--case-id`).
- `--refresh` (bug route step 6) sends the app's explicit reload for that one song, so it writes
  what a reload writes: the song's library entry (for Apple Music, also the recording head its
  other storefronts read), its response and verified-context cache entries, and the shared artist
  caches the lookup touches. It refuses unless the checkout is the clean, deployed production
  commit. Without `--refresh`, "The app gets" runs production's song-library service over the
  read-only library, so it reports what the next ordinary open would serve. Its lookup is
  answered as production's would be: a stale document's refresh by the diagnosis's acquisition,
  a first lookup by a second acquisition that does not refresh (it reads the response cache, and
  reaches providers only when production would). A save runs production's store code in a
  scratch in-memory database seeded with copies of the rows it reads; nothing reaches production.
  The response-cache line's reuse verdict comes from production's lyric service run with every
  provider refused. This Mac's cache reads are slower than production's 300 ms cache deadline
  allows at times; the forecast flags an answer that depended on such a read.
- Committed recordings must meet the current redaction rules (`npm test` checks every one). When
  a change to `scripts/lib/lyric-redaction.mjs` drops or refuses a field, raise its
  `REDACTION_VERSION` and re-record every case and cohort.
- Corpus cohorts replay the same way: `scripts/benchmark-catalog-word-timing.mjs --record DIR` saves
  each case's redacted recording, and `--replay DIR` reruns the cohort offline (up to
  `--concurrency 8`). The default cohort's recordings are in
  `tests/fixtures/provider-cassettes/measured-discovery/`. Each recording replays at the latency
  its recording verified (`replay.latency`: instant, else recorded), as corpus cases and
  `diagnose-song --replay` do. On 2026-12-10 that took 20 s for the cohort against 158 s live.
  - An instant replay answers every provider at once, so it can't show a deadline or hedge
    change. For such a change, replay with `--latency recorded` (48 s), and read a
    `cassette_miss` there as possibly caused by timing rather than a gap in the recording.
  - A replay shows what this code selects from recorded responses; only a live run shows what
    providers return today. Re-record when a change adds provider requests: a replay that misses
    a request reports it.
- Recordings are redacted because this repository is public: performed words are permuted under a
  discarded key; timing, structure, credits and metadata stay. A host with no redaction rule in
  `scripts/lib/lyric-redaction.mjs` is refused rather than stored, and so is a recording in which
  any original lyric row survives in a field the rules don't cover (the error names the field; add
  a rule for it). A redacted sheet can read differently to production by chance, so recording tries
  up to three keys and keeps the first whose replay reproduces the live result.
- Redaction keeps the rows the notice and credit policies hide verbatim and permutes the rest. When
  a policy change starts hiding a new row shape, recordings made before it hold that row permuted,
  and replay serves it as a sung line. Scan every cassette for the row's shape (a literal search
  misses permuted text) and re-record the ones that hold it.

## Change Policy
1. Add or update tests before behavior changes.
2. Keep `npm test` hermetic (no external network assumptions).
3. Use dependency injection in handlers for testability.
4. Do not hardcode supported scripts/platforms in API responses.
5. Contract changes must be explicit and reviewed.
6. Migrations, prompt changes and song-library changes get a council review, following the app
   repository's `docs/agent-skills/lyrica-work/references/review.md`.

## Definition Of Done
- All relevant tests updated.
- `npm test` passes locally.
- API and stored-data changes land together with the app change that needs them, with contract
  files updated, and the report says what an installed build loses.
- Commit or PR includes short testing evidence with commands run.

## Checkpoint Delivery
- At satisfactory, verified checkpoints, merge into `main` and push `main` without asking for additional approval. The user authorizes direct mainline delivery during this project's current development phase; a pull request is optional.
- Pushing `main` deploys production. Apply migrations to the production database before the push.

## The owner's time
The owner reads reports on a phone between other work. Ask only for a product or taste choice,
spending beyond the budget below, an action that needs approval (new hosted resources, new paid
keys or plans, offer codes, messages to anyone but the owner, deleting production data,
force-pushing `main`), or something only they can do.
- **Bug reports run the whole route** without further prompts: reproduce on the owner's exact
  route (song, service, device), find the root cause, make a durable fix with a test that fails
  without it, run the council and the checkpoint, publish, refresh the server data the owner's
  phone holds for the case (`diagnose-song --refresh`), and show the reported instance fixed. A
  song report also adds a corpus case, recorded before the fix (`diagnose-song --add-case
  --failing`).
- **Finish your own next step.** When the next step is a measurement, an experiment, a rerun or a
  read-only check that writes nothing to production, run it. Paid API experiments may spend up to
  $5 each and $15 per thread without asking; state each spend in the report.
- **Keys:** before asking the owner for an API key, run `lyrica-secret has <name>` and follow the
  app repository's `docs/SECRETS.md`. A script that needs a paid key reads it from the same store.
- **Keep updates rare.** Go straight to the result for short tasks. On longer ones, send a
  sentence only when a finding changes the plan, delivery is at risk or the owner needs to act.
  Skip routine steps, unchanged waits and empty headings. Lead the final reply with the outcome,
  then give the commit, evidence and any gaps once.
- **Make requests stand alone.** Name the song or feature and what the listener would notice.
  Ask once in plain language, without internal codes. Recommend a choice and explain what happens
  without a reply. Proceed on reversible defaults within scope. Silence never grants approval.

## Execution Loop
1. Make one focused change.
2. Add or update tests first (or in the same change).
3. Run `npm test`.
4. Ship only with passing hermetic gates.

## Scope Notes
- `test:live` can fail due to upstream API drift and is not a merge blocker.
- Preserve current behavior if implementation is imperfect; record known deviations in tests.
