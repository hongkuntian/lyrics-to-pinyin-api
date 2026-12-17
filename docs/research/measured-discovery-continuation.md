# Measured timing discovery across catalog names

Readable lyrics and complete measured word timing are separate acquisition
goals. A line-synced success previously stopped Apple catalog-localization
searches and Spotify's verified native-artist continuation. A freshly validated
provider-ID hint also returned before ordinary discovery. These paths could
keep returning LRC even when another admitted spelling or sheet had YRC/QRC/KRC.

`needsTimingDiscovery` now supplies the common stopping rule. Complete measured
vocal coverage, instrumentals, listening-reviewed timing and reviewed
replacements stop optional discovery. Otherwise a capable provider or verified
catalog spelling can improve a readable baseline. Explicit provider selection
retains its first opportunity. Optional failure preserves the readable source.
Progressive readers can receive that baseline while acquisition continues.
Cancellation prevents late publication and cache writes. Provider deadlines,
request deadlines, query limits and two-provider fanout remain unchanged.

Fresh line-only or sparse ID hints are readable fallbacks, rather than evidence
that discovery is finished. Complete source-bound hints still avoid search.
Line-only and sparse measured positives with upgrade support expire after five
minutes in response memory, canonical and Redis caches; complete measured
responses retain the normal one-day lifetime. Acquisition and verified-context
policies invalidate results created under the former stopping rules.

Artist spelling recovery remains bound to provider identities. NetEase's
verified artist-ID profile may supply an unaccented spelling of its Latin alias
(`René Liu` / `Rene Liu`). This does not fold song titles, other scripts, unknown
artists or contributor lists. Recording duration, version, ISRC conflict and
complete-credit checks continue to apply.

Edition evidence also travels through acquisition. A positive Spotify explicit
flag qualifies a provider's explicit release marker without qualifying clean,
live, remix, remaster or other editions. Apple acquisition derives explicitness
from server-fetched catalog ratings, including iTunes `trackExplicitness`, and
passes the consensus to source discovery. Conflicting known territory ratings
grant no explicit authority. Client flags cannot grant Apple edition authority.
NetEase and Kugou retain known source explicitness for Apple conflict rejection.

## Reproducible coverage checks

The live harness calls the actual acquisition service and formatter with live
providers, fresh service instances, explicit response-cache refresh and the
ordinary production deadlines. It verifies source-bound cue coverage and
Spotify response binding, and retains metadata and counts rather than lyrics
or download capabilities. It does not authenticate to the deployed app API.

```sh
node scripts/benchmark-catalog-word-timing.mjs \
  --corpus docs/research/measured-discovery-corpus.json --out original.json
node scripts/benchmark-catalog-word-timing.mjs \
  --corpus docs/research/country-chart-word-timing-corpus.json \
  --concurrency 2 --out country-charts.json
node scripts/benchmark-catalog-word-timing.mjs \
  --corpus docs/research/source-positive-word-timing-corpus.json \
  --out source-positive.json
```

`--baseline-root <checkout>` compares the same frozen requests with another
source tree; mode order alternates. `--runs 2` repeats every request without
best-of-retry scoring. The optional case concurrency is bounded at two.

The original corpus contains 16 Apple and 12 Spotify requests, including the
reported recordings. The larger country corpus freezes the first ten chart
placements in GB, FR, DE, BR, MX, IN, JP, KR, TW and HK from Apple's
[Music Marketing Tools feeds](https://rss.marketingtools.apple.com/), using
`/api/v2/<country>/music/most-played/50/songs.json`. It retains 100 placements
covering 88 distinct Apple IDs. Spotify catalog lookups resolve 94 counterparts;
six unresolved pairings stay visible. Verified Apple catalog localizations and
four provider artist-profile bindings qualify additional catalog-name matches.
These are metadata relationships, not acoustic equivalence proof.

The availability-qualified corpus freezes 109 requests: every chart pair with a
measured source found during screening, including failed counterparts, plus all
source-positive original cases. Availability evidence is never passed as a
source-ID hint to acquisition. Failed eligible requests remain in the coverage
denominator. Timing-negative and unresolved chart cases remain in the larger
screening corpus; a failed lookup does not prove upstream timing is absent.

The availability-qualified cohort includes nine chart locales, and the original
regressions add other storefronts. This is an availability-conditioned sample,
not a random estimate of global catalog coverage. Network caches, source
availability and host scheduling remain uncontrolled. Public metadata and cue
coverage do not prove acoustic synchronization, stock Dynamic Lyrics parity,
deployed authenticated acquisition or phone display behavior.

Hermetic coverage exercises verified localizations after line timing, fresh
hint continuation and failure, complete-hint reuse, progressive publication,
cancellation, sparse cache expiry, protected timing, provider-profile accent
handling, explicit/clean separation, and the benchmark's failed-case accounting.
Deadline fixtures advance a virtual clock after each acquisition stage starts;
they assert the original shared deadline without depending on host wall time.

The manual **Measured timing coverage** GitHub workflow runs the frozen
availability-qualified cohort on an independent Node 24 runner and retains the
metadata-only report. Its default acceptance threshold is 99%; callers may
require 100% and select up to three repetitions. Every attempt counts. The
workflow has no schedule or app-account credentials, and stays separate from
hermetic CI. The CLI accepts the same gate with
`--minimum-available-rate 0.99`; failed gates retain their report and exit nonzero.

## Dictionary script variants

The exact Spotify report `4xZIMRwaaBx7CZMmM6KLuh` supplies “沒那麽簡單”
on 簡單不簡單, duration 310133 ms. The old character converter left `麽`
unchanged while sources used `么/麼`, rejecting otherwise matching metadata.
The native display converter could already show the ordinary simplified title,
which hid the metadata difference from the visible reader.

Recording comparisons and provider discovery queries now share generic OpenCC
traditional-to-simplified conversion after the historical normalization. It
covers dictionary variants such as `麽`, `羣`, `牀`, `祕` and `峯`; regional
vocabulary conversion, transliteration and fuzzy titles are not enabled. Extra
Chinese variant recovery does not apply to names containing Japanese kana or
Korean Hangul. Artist credits, editions, ISRC conflicts and duration still qualify
every source independently. Raw request hashes, source words, cue positions,
timing revisions and published negative lyric fingerprint recipes stay intact.
The acquisition policy version changes so old readable responses and ID hints
do not suppress this discovery path.

The exact reported Spotify recording and public Apple counterpart `540287928`
are retained in both regression and availability-qualified corpora. Their
availability evidence routes no provider ID into ordinary acquisition. The
separate shorter 248910 ms Spotify release is not substituted.

## Same-reading title spellings

Chinese titles have variant spellings that script conversion does not join:
飄洋過海 and 漂洋过海, 妳 and 你, 想像 and 想象, 惟一 and 唯一, 部份 and 部分.
`title-spelling.js` treats two titles as one spelling when they have the same
normalized length, at most one Han character in four differs (at least one),
and each differing pair shares a toned pinyin reading. It never admits a
recording by itself. The Spotify name gate and the Taiwan localized credit
accept it only on the played release (the same normalized album) and the tight
clock (QQ: equal whole seconds; others: within 0.5 s). Every performer, version
and work check still runs.

A frozen unseen check on 2026-12-17 used 200 general Han-title Spotify songs and
28 titles containing a variant character. Requests were modeled as App Remote
from public Spotify pages, with the Apple catalog configured. Old and new code
replayed identical recorded provider replies. Pairs whose old code made
unrecorded requests were captured live again on both versions. Complete measured
words went from 134/200 to 134/200 and from 9/28 to 11/28. There were no losses
and no other source changes. 一生只有妳 (陳思安) became NetEase 219708 一生只有你,
and 妳知道我在等妳嗎 (張洪量) became QQ 4935629 你知道我在等你吗.

## Where unseen misses stop

In that sample, 83 of 228 songs lacked complete measured words. Each miss was
replayed with tracing. Unused QQ and NetEase listings on the played release were
previewed. Misses with no such listing were searched again by title, by title
and artist, and by title and the native name that Wikidata links to the Spotify
artist ID.

| Where it stops | Songs |
| --- | ---: |
| No sheet with word timing found for the release: line-only, text-only or nothing | 56 |
| A QQ or NetEase listing on the release and clock has word timing, but the artist or title evidence did not pass | 10 |
| Kugou has a KRC sheet under the artist's native name, the same title and a clock within 0.5 s | 9 |
| Most but not all words are timed (5 are served with partial timing; 殘廢 keeps lines) | 6 |
| A complete sheet arrived only after the live deadline | 2 |

The ten blocked listings are Latin or alias credits that have no
provider-ID-linked identity: A-Mei Chang/张惠妹, Wu Bai/伍佰, Victor Wong/品冠,
Fan Yi Chen/范逸臣, BCW/B.C.W.懒领阶级, Ronald Cheng/郑中基 and 小旺福/旺福.
Descriptive title suffixes blocked the others: 偶像劇「聽見幸福」片頭曲,
三立偶像劇[料理高校生]片尾曲 and 2008新版. Wikidata often has both spellings.
For A-Mei Chang it lists "A-Mei Chang" and 張惠妹 but no NetEase artist ID, so
the identity rule abstains unless two NetEase profile names match.

Production searches Kugou with the Spotify credit. Under a Latin credit
("Zhang Qing Fang - 大雨的夜裡") Kugou returns nothing. The nine native-name
sheets are 陈升 然而, 张清芳 大雨的夜里, 谢金燕 练舞功, Cookies 贪你可爱,
王识贤 爱你爱到老, 蔡依林 听说爱情回来过, 陈晓东 借借你肩膊, 江玲 我的小妹 and
陈百强 试问谁没错. Kugou lists neither album nor performer IDs. Admitting these
would rest on the title, an ID-linked performer name and the clock alone, a
weaker release check than QQ or NetEase get.

Evidence (outside the repository): `~/.codex/lyrica-workflow/evidence/qqrose-1217-1215`.
