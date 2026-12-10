# Lyrics latency and cache behavior

Requests retain the existing 2.2.0 response contract and recording validation. The default provider order now hedges the next lookup after 350 ms, with at most two providers active. Verified timed lyrics win; untimed lyrics leave a 350 ms opportunity for timing. Explicit source requests keep their sequential preference. Losing requests are aborted, and the overall lookup budget remains bounded.

Responses use a bounded, 24-hour in-process cache (128 entries, 256 KB per entry), a shared Redis cache and same-key inflight sharing. Keys retain full recording metadata, requested language/source, catalog/storefront and stable pronunciation options. Verified catalog aliases are cached against the exact original request. Errors are not cached.

Redis reads/writes have 300 ms budgets, a 60-second circuit breaker after failures/timeouts and no SDK retries beyond one: with `retry:false`, Upstash 1.35 still retries a network error once, immediately, but not an abort. Cache writes use Vercel `waitUntil` and do not delay responses. A command that passes 300 ms throws (Upstash's auto-pipeline reports the abort as `res.map is not a function`), so the caller sees a miss and bypasses the cache for 60 seconds, never a wrong value. The wrapper (`api/utils/redis-client.js`) forwards every argument of `get`, `set`, `setex`, `eval` and `pttl`; until 2026-12-10 it dropped `set`'s options, so the MusicBrainz gate's `SET NX PX` lease was an unconditional write that never expired and never made another instance wait. The lease now uses `lyrics:musicbrainz:request-lease`, because production still held the old `lyrics:musicbrainz:request-gate` key with no expiry. A refused lease reads the holder's PTTL and sleeps that long (a few commands per wait, not a poll), and a failed lease command trips the 60-second breaker. `tests/unit/musicbrainz-gate.test.js` checks two instances against one Redis that keeps NX, PX and PTTL. The new `LYRICA_CACHE_KV_REST_API_URL` / `LYRICA_CACHE_KV_REST_API_TOKEN` variables take precedence over legacy `LYRICS_KV_*` configuration. Never commit their values.

On 6 September 2026, both legacy resources were reported as uninstalled and their endpoints failed DNS. A replacement `lyrica-lyrics-cache` was connected to production and preview in `iad1`, using the free plan with automatic upgrades disabled. Live local-handler verification against that shared cache returned a 748 ms provider miss followed by a 115 ms Redis hit from a fresh handler with zero provider calls. This is a small local measurement, not a production percentile.

Response headers:

- `X-Request-ID`: joins request/provider/cache-write logs.
- `X-Lyrics-Cache`: `MISS`, `MEMORY`, `REDIS`, or `COALESCED`.
- `Server-Timing`: cache read, provider search/lyrics, alias resolution, romanization, shared wait and total durations as applicable. Canceled provider spans may finish after the response; logs and headers reflect only completed stages.

`npm test` passes 61 hermetic tests. New coverage checks real reuse, coalescing, losing-request cancellation, slow primary fallback, mismatch rejection, timed preference, explicit sources, hanging cache, detached writes, cache expiry/eviction and parent deadlines.

Both `/api/music-romanize` and `/api/romanize` now use the same replacement-cache configuration and bounded per-command clients. Text-only romanization also treats cache reads/writes as optional and registers background writes with `waitUntil`.
