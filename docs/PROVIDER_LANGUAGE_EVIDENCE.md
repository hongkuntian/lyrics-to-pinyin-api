# Source-bound provider language evidence

Automatic Apple and Spotify lyric acquisition can return optional
`metadata.language_details.provider_evidence`. It records a selected provider's
declaration alongside the existing text estimate. It does not replace `primary`,
change pronunciation, choose a translation target, confirm a language, admit a
pronunciation profile, or establish recording equivalence.

The 26 October 2026 read-only audit inspected two songs for each of ten expansion
languages and two controls through four providers. QQ detail responses contained
useful language categories; Kugou search contained specific, broad, empty and
incorrect labels. QQ classified the Malay control as Indonesian, and Kugou
classified an Italian source as English. Provider-only fallback, including from
an unresolved text estimate, would therefore manufacture certainty. The retained
audit is research evidence, not audio-language gold or a population benchmark.

## Acquisition and source binding

QQ captures language from the already-fetched detail/QRC batch or fresh numeric
source lookup. `/data/track_info/language` is preserved as an uninterpreted enum;
`/data/info/lan/content/N` is interpreted only under the exact `歌曲语种` heading.
These are distinct namespaces. A category ID of zero is not absence. The lyric
response's default nested `track.language`, reading tags, translations and artist
labels supply no source-language declaration.

Kugou captures `/candidates/N/language` from its existing search response. Its
instrumental filter remains intact. Duplicate records for one ID retain optional
language disagreements without changing the existing recording/timeline checks.
Separate tied sources do not vote or transfer declarations to the winner.

No language-only request, translation/phonetic download, retry, provider
reordering, or longer deadline is introduced. QQ rows that reach the measured
QRC download without a bound detail carry the exact-ID detail query in that
same musicu batch for Spotify requests only; a failed batch, or a failed lyric
subresponse inside a successful batch (`code 2001`, a malformed answer), falls
back to the standalone QRC request within the same deadline. A lyric
subresponse that names another song is a refusal and is not retried. Apple Music requests send exactly the requests they did
before. The only album request is the Spotify marker check described
under "Spotify provider dialect estimate". QQ legacy fallback without
detail and providers without observed declarations remain eligible. NetEase and
LRCLIB receive no speculative enum/YAML mapping or extra discovery request.

Observation records live outside provider-song JSON identity comparisons. They
are attached to the decoded primary/original-associated sheet only after the
adapter's existing ID/header checks. Analysis independently checks the selected
provider and exact ID, body role, format, field and observation namespaces. The
body hash binds the final exact ordered text array analysed, not an Apple/Spotify
identity or a claim that every word is sung. An original-associated slot may still
contain a transliteration; no missing native script is invented.

## Interpretation

Specific exact labels map lexically to language candidates: Japanese, Korean,
German, Russian, Thai, Indonesian, Spanish, Portuguese, Italian, Vietnamese and
English. `印度语`, `其他` and `小语种` remain broad. Missing, empty, unknown,
uninterpreted numeric and malformed fields remain distinguishable. Strings are
not fuzzily normalized into a recognized label. Numeric namespaces are never
cross-mapped or interpreted from their apparent agreement.

| Evidence condition | Decision | Effect on existing text analysis |
|---|---|---|
| No eligible observations | `absent` | None |
| Invalid binding, wrong body role, malformed/over-limit collection | `unusable` | None |
| Only broad/unknown/empty/enum-only data, or an unknown/broad companion | `unspecific` | None |
| Different specific declarations | `declaration_conflict` | None |
| One specific declaration; text is `und` | `declared_only` | None |
| One specific declaration equals the text estimate | `agreement` | None; no certainty upgrade |
| One specific declaration differs | `disagreement` | None; preserve both estimates |

All legacy v1 fields remain intact, including per-line languages, script
presence, mixed status, confidence and pronunciation basis. `mixed:false` is not
monolingual proof. Russian/Bulgarian, Indonesian/Malay and Latin
Hindustani/Hausa/Korean-romanization ambiguities are not globally remapped.
Explicit processing language/system overrides keep their existing precedence.
The v1 sidecar's Chinese catalog-category and wording interpretation is
unchanged; the Spotify-only Mandarin/Cantonese estimate below is a separate,
independently versioned field.

The sidecar is immediately usable as declared-language evidence and a conflict
signal. A future context/confirmation consumer must bind its semantic revision
into that consumer's independently versioned authority; this feature does not
silently alter existing source/text/reading/timing revision recipes or migrate
saved documents. Selected-source learning capsules retain their existing
contract. Historical responses may omit the optional sidecar.

## Bounds and hashes

The formal standalone schema is
[`provider-language-evidence.schema.json`](../contracts/provider-language-evidence.schema.json),
embedded byte-for-byte as an optional property in the existing music response
schema. Collections contain at most eight observations; raw scalar strings have
at most 256 Unicode code points. A malformed or oversized optional collection is
unusable rather than a truncated, apparently complete declaration. The emitted
sidecar is capped at 4 KiB. At the existing 160,000-byte response boundary,
language diagnostics are omitted before valid measured word cues are removed.

`body.text_sha256` hashes UTF-8 compact JSON of the exact ordered text array.
`semantic_sha256` hashes the evidence version, selected source, body descriptor,
ordered interpreted observations without `observed_at`, unchanged base v1
analysis and any unusable reason. Object keys are recursively sorted, array order
is preserved, and observation order uses lexicographic canonical
`[operation, namespace, field, raw]`. No text normalization is applied. A changed
source, body, declaration, namespace, role or detector result changes semantic
identity; observation time alone does not. This is not a raw-response-byte hash.

Actual observation time is retained on cache reuse. The evidence version enters
response, context and shared-acquisition cache policy, so an old response is not
relabelled with newly installed evidence semantics. Cache hits never fetch language
metadata. Existing immutable library documents are not rewritten.

## Metadata and measured timing

The bounded NetEase reserved `{t,c:[{tx,...}]}` metadata format is recognized at
every sheet position. Unknown shapes and timestamped JSON lyrics remain intact
in LRC; unknown YRC rows still refuse the entire edition. The same sheet-wide
32-container bound applies. Removing these containers prevents credits from
contaminating text analysis or causing a valid measured sheet to fall back to
LRC. Already-accepted words and cues retain their existing YRC revision recipe;
the acquisition cache capability changes for the newly accepted parser behavior.

An incomplete source-ID hint can start request-owned readable formatting while
ordinary discovery continues inside its original provider deadline. Formatting
no longer occupies that discovery opportunity. Existing best-candidate,
cancellation, publication and cleanup fences still apply. No timing selection
threshold changes, interpolation, grafting of cues, retries or longer windows are
introduced. Complete measured coverage keeps its current priority over sparse
coverage; listening-reviewed timing remains protected.

Hermetic regressions cover actual adapter request ledgers, unchanged text/cues,
cache replay, explicit overrides, source/namespace/role refusals, finite language
decisions, response-size priority, late structured metadata and held hint
formatting on Apple and Spotify paths. Controlled timings measure local
scheduling/CPU under injected conditions; they do not establish live provider,
network-tail, audio-alignment or native-display performance.

## Spotify provider dialect estimate

Spotify responses can carry optional
`metadata.language_details.provider_dialect` (version `provider-dialect-1`,
schema [`provider-dialect.schema.json`](../contracts/provider-dialect.schema.json),
embedded in the music response schema). It is a changeable Mandarin/Cantonese
estimate read from the finally selected source's dialect label, not a recording
or audio-language proof. Apple Music requests, their cache keys and
`provider-language-evidence-1` are unchanged.

The estimate is emitted only on the final response, never on an early
progressive publication, and only when all of these hold:

- the v1 sidecar is bound to the selected QQ or Kugou row, describes the
  original slot and is `unspecific`, and the lyrics are not instrumental;
- every QQ `歌曲语种` category or Kugou search label is exactly `国语` (`cmn`) or
  exactly `粤语` (`yue`), all the same; `纯音乐`, `其他`, `伴奏`, empty labels and a
  bare numeric QQ track enum give none;
- the selected row is on exactly the request's album (nonempty normalized album
  equality, with no live-label or soundtrack-album allowance; recording
  admission keeps its own album rule). Kugou search rows carry no album, so
  Kugou currently never emits;
- any Mandarin or Cantonese wording in the source or request title agrees.

There is no cross-provider vote. `source` names the selected provider and ID,
`evidence_sha256` is the v1 sidecar's `semantic_sha256`, and `text_sha256` is the
`selected-source-text-1` hash of the response's ordered `lines[].original`.
An estimate is valid for a response only when its source is the response's,
its `evidence_sha256` is the response's `provider_evidence.semantic_sha256` and
that evidence declares exactly its label, and its text hash is the response's
lines. An estimate is left out when it would take the response over the
160,000-byte limit.

The version enters the Spotify response cache key. The shared Library never
stores the estimate in the immutable document. The request pointer stores it
with the provider evidence it was derived from, as a pair:
`request_evidence.providerDialect` and `request_evidence.providerEvidence`.
The immutable document keeps the evidence of its first acquisition, which may
carry no label at all (documents saved on main from QQ legacy rows), and the
document ID ignores evidence, so a later acquisition lands on the same
document. A pointer read therefore serves the pointer's pair: the document's
response with the pair's evidence in place of the document's own, and the
estimate beside it. The pair applies only while its evidence names the
document's source and has the document's own evidence body (slot, field,
format, analysed-text hash, scripts), the estimate is valid for the result
and the result stays within 160,000 bytes. Otherwise the document is served as
it is, with no estimate. A same-document refresh adds, replaces or withdraws
the pair; a refresh that reuses its cross-release timing proof writes only the
pointer's pair, without renewing the pointer's age.

Progressive readable frames carry an estimate only while it is valid for that
frame's own source, evidence and text (`lyrics-delivery.js`); a raw response
carries none that is invalid for itself. A valid estimate in a stale Library
frame or a warm cache answer can still be withdrawn by the refresh's final
frame, as any refresh can withdraw it.

### QQ marker admission for Spotify

QQ often lists only a dialect-marked edition such as `红日 (粤语)`. For an App
Remote Spotify request (incomplete artist credits) whose title has no dialect
wording, a QQ row may match when its title differs only by one bare trailing
`(粤语)`, `(粵語)`, `(国语)` or `(國語)` and its album equals the request's album
after normalization. Before such a row can win, be reused from the Smartbox
measured hit or a cached source hint, one batched QQ album track-list read
(`music.musichallAlbum.AlbumSongList`, at most four albums and 100 tracks each)
must show the row on the album and no other track sharing its title stem,
including a competing rendition whose dialect suffix is spelled without
brackets (`红日-国语版`, `红日：国语版`, `紅日 國語`). Only
a row that already passes the gates that read no names (duration, ISRC,
explicit flag, versions and album edition, with the marker removed) is worth that
read, and the read is optional work bounded to 1.2 s and QQ's optional-work
margin. It never holds back unmarked work. On the Smartbox route the legacy
search starts beside it, and the route stops waiting for it once the legacy
rows arrive. On the legacy route the selection QQ would make without the marked
row (every tied row, at most three sheet reads at once) runs beside it. When the
proof changes the best rows, that selection is not stopped: once it has found
its row, the new rows are selected only inside QQ's optional-work margin, with
the sheets already read, and otherwise that row is the answer, as when the
proof does not answer in time. So optional proof never costs an eligible
unmarked result. An unreadable, truncated, stalled or conflicting album refuses
the row. A marker-admitted row found by the legacy search is accepted only
while the fresh exact-ID detail read with its first sheet (whether or not that
batch's lyric subresponse came back) passes the same name-free gates and names
the identity the row was admitted with: the same performer IDs, the same album
ID and MID, and the same dialect (`粵語` is `粤语`). A detail that contradicts it
(another duration, ISRC, explicit flag, version, performer, album or dialect), or
that binds but cannot be read, refuses the row; a detail that cannot be bound
keeps the plain sheet fallback, with no label. An unmarked row whose batch has
no usable lyric subresponse keeps its standalone sheet, and keeps its detail's
label only while that detail names the search row's album (ID, MID and name)
and the same Mandarin or Cantonese title wording. An admitted row's
own sheet may name the title without the marker (`[ti:K歌之王]`). QQ's queries
are unchanged for every title. Only when they select no QQ row for a Spotify
title with a theme-description suffix (`紅日 - 電視劇「…」主題曲`) and found no
candidate at all, QQ searches once more with the suffix removed (`红日`), under the
same gates and inside QQ's own deadline. A first search that ranked a row and
refused it, proved a sheet conflict or left metadata unresolved is final and
runs no recovery. The recovery starts from what the first search learned per
ID: a fresh detail it read wins over a stale legacy echo of the same ID, and an
ID it excluded or refused stays so, whether the legacy rows or the artist
identity answer first. A recovery that finds nothing, fails or
runs out of time leaves the first answer.

QQ's legacy search can fail or stall while Smartbox answers (on 2026-12-10 it
answered HTTP 500 after about 5.7 s to every query, which used the whole 6 s
deadline before 紅日's recovery could start). So when the first search's
Smartbox rows hold nothing it could select or refuse (no compatible row, and no
row an observed artist ID could admit), its legacy search no longer stands
between it and the recovery:

- a legacy search that fails (an HTTP or transport error, a malformed answer)
  found no row and refused none, so it is a discovery miss and the recovery
  runs at once;
- one that has not answered 1 s after it was sent has the recovery started
  beside it, from what the first search has learned so far;
- one that has still not answered at QQ's optional-work margin, once that
  recovery has selected a row, is a discovery miss too.

Legacy rows that arrive in time keep their precedence: the first search
continues as before, and its selection or refusal (equal rows with conflicting
sheets, conflicting duplicate rows) is final. When it then finds nothing, the
recovery that started beside it answers only if the first search learned
nothing more per ID after it started; otherwise the recovery runs again, as
before. A recovery that finds nothing leaves main's answer, including the
legacy search's provider failure. A legacy search that answers within 1 s sends
exactly the requests it did before, and no other search (Apple Music, a title
without a theme description, the recovery itself, or a first search that holds
a candidate) changes, apart from a deferred Smartbox answer (below). A healthy
legacy search slower than 1 s (one measured 紅日 search took 1.16 s) also has
the recovery started beside it: its outcome is the same as before, but QQ
sends that recovery's extra requests.

Every other QQ search answers from what Smartbox can prove when the legacy
search fails or stalls. Main's Smartbox route already selects without the
legacy rows whenever its best rows all carry a measured (word-timed) sheet
from its hint batch, so the only Smartbox answers the outage cost were those
main threw away: QQ's Smartbox lists some items with an empty singer (long
audio such as `《吻别》张学友：我的世界开始下雪…`), and main ends its Smartbox
route at such a hint with a provider failure and searches the legacy list
instead. 吻別 (Spotify and Apple Music) lost its measured 105648715 that way.
Such an answer is now deferred, not discarded:

- while the legacy search answers within 1 s, QQ sends exactly main's
  requests and the deferred hints are never read;
- a legacy search that fails is a discovery miss, and one silent for 1 s has
  the same search run again beside it, now with the deferred hints (every
  one of them read, the unnamed item too) and with the legacy search taken as
  failed: it sends no legacy request, and every admission rule applies as
  when main's legacy search fails;
- legacy rows (or a refusal of them) that arrive before QQ's optional-work
  margin keep their precedence, and that rerun is stopped; a legacy search
  still silent at the margin, once the rerun has a row, is a discovery miss.

The rerun's answer is the search's answer. When it selects nothing, main's
legacy failure stands. A first search of a theme title with a deferred answer
holds no row, so it has both started beside its legacy search: the rerun of
its own search and the theme recovery. Its rerun answers first, as the first
search would with the legacy search failed; when that selects nothing, the
search is a discovery miss and the recovery answers as before.

Work started inside another optional scope (a theme recovery's own deferred
rerun, for example) releases its row 50 ms before that scope ends, so only
the enclosing scope's timer fires at QQ's optional-work margin. Before, both
fired at that instant, and a row the recovery had found was lost to the tie.

The legacy list is the cross-check for every Smartbox row that main does not
select early. It lists up to 30 rows against Smartbox's 10 suggestions, so it
can hold a better-scored row (the request's own album, a closer duration), an
equal row whose sheet conflicts (`duplicate_candidates`), the same ID with
another MID, or a solo row that outranks a duet. Nothing QQ can read without
it shows that none of these exists: an album track list shows one QQ album
ID, while QQ can list the same album name under other IDs (Smartbox lists
`十一月的萧邦` as 60671 and 25131446). So without the legacy rows QQ admits
exactly what main's Smartbox route admits without them: best rows that all
carry a measured sheet (agreeing, when equal), or, under an incomplete App
Remote credit, the observed-identity route's own legacy-failure rule (a solo
row only). A row with only a line-timed sheet,
which waited for the legacy rows on main, is refused, as are hints QQ cannot
read within the request's duration (`state.unresolved`; 珊瑚海's
`《珊瑚海》周杰伦完整版` names a singer with ID 0 and no album). The QQ corpus
shows nothing lost by that choice: of the 14 winners the outage cost, Smartbox
lists only 吻別's (twice) and 珊瑚海's, and 珊瑚海's 718486 has only a
line-timed sheet and shares its hints with that unreadable item anyway.

The legacy search itself has been read from `shc.y.qq.com` since 2026-12-13.
The outage above belonged to `c.y.qq.com`: the same `client_search_cp` request
answered there with HTTP 500, mostly after about 5.7 s, while `shc.y.qq.com`
answered it with the same leading rows; the full 30-row lists can differ in order (from a US network the two names resolve to
different Tencent addresses). On 2026-12-13 from 15:23 to 15:42 UTC, 16 of 16
queries failed on `c.y.qq.com` and 16 of 16 listed 30 rows on `shc.y.qq.com`
(median 2.1 s, at most 4.4 s; `吻别` lists 105648715 first, `Jay Chou 晴天`
97773, as the pre-outage QQ answers did). That day's corpus recordings sent 108
legacy searches to `shc.y.qq.com`: 107 answered (median 2.2–2.7 s, at most
6.4 s) and one answered HTTP 500 after 6.6 s. `c.y.qq.com` answered again from
about 16:00 UTC (16 of 16, median 3.3 s, at most 5.6 s, the same first rows),
still slower than `shc.y.qq.com` in the same rounds (median 1.8 s, at most 3.1 s).
Smartbox stays on `c.y.qq.com`, which answers it in about 0.7 s. Without the
legacy list QQ could not find a row for an artist Smartbox knows only by a
Chinese name: Smartbox lists nothing for `听妈妈的话 Jay Chou` or `成全 Rene Liu`, and
聽媽媽的話 (Spotify 4GKpv9f2Rqa9rThTJVivSM) answered HTTP 502 when LRCLIB was down
too. The handling above still covers a legacy search that fails or stalls on
either host; at `shc.y.qq.com`'s usual 2 s the 1 s hedge starts more often,
which adds requests but keeps the legacy rows' precedence.
