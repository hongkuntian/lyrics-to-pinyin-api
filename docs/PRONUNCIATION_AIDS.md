# Pronunciation aids

Japanese and Korean have text-derived beta reading profiles. These are separate from translation language and explanation language. They do not identify how a particular singer pronounces a lyric.

| Profile | Source | Notation | Script | Engine |
| --- | --- | --- | --- | --- |
| ja-hepburn | Japanese | Hepburn romaji | Latin | Kuromoji 0.1.2 / Kuroshiro 1.2.0, Lyrica rules 1 |
| ja-kana | Japanese | Hiragana reading | Hiragana | Same Japanese analysis |
| ko-revised | Korean | Revised Romanization | Latin | Koroman 1.0.16, Lyrica rules 1 |
| th-paiboon | Thai | Paiboon | Latin | Wiktionary, ICU, Lyrica rules 3 |
| ar-latin | Arabic | Lyrica sung reading | Latin | gpt-6-astra, recipe ar-sung-3 (generated) |

Japanese analysis preserves multi-character readings and particle pronunciation, combines auxiliary endings, and handles volitional long vowels separately from ordinary vowel sequences. Kana retains lexical spelling, including particles は/へ/を. Korean uses pronunciation rules for liaison and assimilation; its native reading field retains Hangul orthography. Revised Romanization is not a phonetic transcript and does not encode every spoken distinction. Neither engine sees audio. Ambiguous kanji, names, artistic readings and stylized spellings remain limitations. Unknown readings remain original text with an explicit unresolved status. Mixed Latin text, punctuation and graphemes remain intact.

## Request and storage

Authenticated `POST /api/song-library` accepts:

```json
{"action":"pronunciation","documentID":"<document id>","sourceHash":"<source hash>","profileID":"ja-hepburn"}
```

It returns `{version:1,state:"ready",pronunciation:...}`. The capabilities action advertises `pronunciation.contractVersion` and available profiles. `contracts/pronunciation-aid.schema.json` defines the artifact. Segment offsets count extended grapheme clusters within `lyricText`, excluding a speaker prefix. Segments cover the exact original text; readings must never be used to reconstruct source offsets.

Migration `013-pronunciation-aids.sql` stores annotations separately from immutable lyric documents and translations. Identity includes document, source hash, profile version and engine version. Reading revision identifies the source analysis independently of romaji/kana rendering. Repeated requests reuse the stored artifact; concurrent insertion retains the first canonical artifact. This deterministic path makes no model calls and reserves no paid generation budget. Existing authentication and rate limiting apply.

The legacy romanize endpoints now use the same engines. Music response version 2.4.0 and engine-keyed standalone caches prevent reuse of the old placeholder conversions. Legacy responses keep their whole-line alignment shape; only the separate artifact provides safe grapheme alignment. Existing durable library documents are not rewritten, so saved translation and learning identities remain valid.

## Rollout and rollback

Apply the additive migration before promotion. A production build with the one-shot build environment `LYRICA_LIBRARY_MIGRATE_ON_BUILD=1` applies and verifies migrations using the existing private database connection. Subsequent builds verify schema readiness. Do not put credentials in a request or repository.

The default enabled set is every profile in the table above. `LYRICA_PRONUNCIATION_PROFILES` can contain a JSON array of profile IDs, including `[]` to stop new annotation requests. Disabled profiles are omitted from capabilities and return 422 even when cached on the server. Already downloaded app annotations remain usable offline. This switch controls the new artifact path; rolling back the deployment restores the previous legacy processors. Keep the additive table on rollback.

The iOS client validates exact text, profile/engine version and ranges, caches each profile independently and rejects stale responses after a song or preference change. Japanese offers Romaji/Kana/Off; Korean offers romanization on/off. Japanese requires a versioned profile; unversioned embedded readings, including saved selected-source bridges, cannot establish the current engine and must not bypass invalidation. Original lyrics remain readable when a current profile is unavailable. Korean retains its existing legacy whole-line fallback policy.

Japanese engine `kuromoji-0.1.2-kuroshiro-1.2.0-lyrica-2` adds reviewed source-span readings for Blue Bird: `飛翔いたら` → `はばたいたら`, `遊迷` → `ゆめ`, and `共鳴けて` → `あずけて`, based on the [published ruby](https://www.uta-net.com/song/66961/). These artistic readings are not inferred from dictionary kanji pronunciation. The registry requires matching title, artist, duration and album, or the specifically reviewed albumless Kugou source 468823329. Other recordings and unrelated text retain dictionary analysis. Both Kana/Romaji artifacts and newly acquired embedded output share this analysis; existing documents are never rewritten. Profile version and text basis stay unchanged; Korean stays on `koroman-1.0.16-lyrica-1`.

## Adding another notation

Add a versioned profile and a reviewed generator/renderer, then register its permitted source direction. Profiles distinguish `romanization`, `native-reading` and `phonetic-approximation`, with source language, output script, notation and optional reader language. An approximation must declare its intended reader language and limitations. UI locale never implies a pronunciation mapping, and two existing profiles never imply a third direction. Mandarin-friendly Cantonese hints or katakana approximations require separate evaluation and explicit client support before enablement.

No singer-specific correction publication, Japanese/Korean speech synthesis, vocabulary learning admission or character teaching is enabled by this change. Those require their own capability and quality acceptance.

## Verification

Hermetic tests exercise particles, multi-kanji words, kana, long vowels, gemination, Korean liaison/assimilation, mixed scripts, emoji, decomposed Hangul, unknown characters, source identity, profile cache separation, disabled profiles and the additive API contract. Native tests cover stale responses, offline reuse, legacy rejection and unchanged source identity. Account-free UI fixtures use original short lines; they are not evidence of a commercial-song or bilingual human accuracy evaluation.

A broader local 60-line exploratory review motivated the inflection fixes, but is not an independent accuracy score. Beta status remains until a representative J-pop/K-pop corpus and native-reader review justify a stronger claim.

Sources: [Kuroshiro](https://github.com/hexenq/kuroshiro), [Koroman](https://github.com/gerosyab/koroman), [official Korean romanization rules](https://www.korean.go.kr/front_eng/roman/roman_01.do). Redistribution notices are retained in `THIRD_PARTY_NOTICES.md` and the function bundles.

## Contextual Japanese readings

Engine `kuromoji-0.1.2-kuroshiro-1.2.0-lyrica-3` adds bounded conventional-text corrections after analyzer reconstruction and before reading groups are rendered. It handles standalone one/two-person counters, 人気者, and selected deserted-place, food and empty-container contexts. Numeral chains, compounds and punctuation boundaries constrain matching. Lexical kana and pronounced kana remain separate; ambiguous 明日/行く keep the analyzer best effort. Existing recording-bound artistic readings retain priority. No Japanese speech or learning-admission capability is enabled.

The development and independent challenge corpora are model-authored diagnostics, not fluent review or recording/population accuracy. `scripts/evaluate-reading-context.mjs CORPUS BASELINE_SOURCE OUTPUT` compares target readings and reports fixes, regressions and targets that cannot be scored from complete groups. Retain the baseline module from `git show 9680332f9425dc0728a6dba6af89dc87cd28b201:api/utils/pronunciation-aids.js`. The harness resolves dependencies from the current checkout; dependency versions must match the lockfile for a comparable replay.

Reading references: [Kanji Kentei's 辛 entry](https://www.kanjipedia.jp/kanji/0003594700/), [Cambridge's 辛い entry](https://dictionary.cambridge.org/ja/dictionary/japanese-english/辛い), and [Kuromoji token fields](https://github.com/takuyaa/kuromoji.js). The narrow contextual selections remain best-effort rules.

## Korean cluster audit

Engine `koroman-1.0.16-lyrica-2` corrects the standard verb/adjective ㄺ-before-ㄱ exception on a finite set of stems (읽/맑/밝/늙/묽/긁/굵) and endings. The transformed Hangul is used only as a pronunciation intermediate for RR output. Canonical reading, source bytes and grapheme ranges remain the original Hangul. Noun compounds such as 닭고기 and ordinary endings such as 읽다 retain the existing analysis.

The audit corpus also covers liaison, assimilation, palatalization and ㅎ; it does not imply all Korean pronunciation exceptions are solved. References: [NIKL standard-pronunciation explanation for 읽고/맑게](https://www.korean.go.kr/front/onlineQna/onlineQnaView.do?mn_id=&pageIndex=1&qna_seq=316913) and [official Revised Romanization](https://www.korean.go.kr/front_eng/roman/roman_01.do). RR remains distinct from full phonetics and from a recording's actual singing.

## Thai Paiboon profile

`th-paiboon` (engine `wiktionary-20261108-icu-lyrica-3`) reads Thai-script runs (spaces
included, so a spaced ๆ joins its word). `Intl.Segmenter('th')` supplies words; a
word without a reading is re-read together with its neighbours as the fewest listed
words that spell it exactly, which repairs ICU splits such as `เพ|ลง`. Readings come
from `api/data/thai-readings.json`: the first full Paiboon romanization per Wiktionary
headword (CC BY-SA 4.0, see THIRD_PARTY_NOTICES.md), excluding bound forms, letter
names, affixes and bare-consonant abbreviations. Rebuild with
`node scripts/build-thai-readings.mjs <kaikki Thai.jsonl>`; the source checksum is
pinned. `api/data/thai-readings-supplement.json` adds 113 common exclamations,
particles, informal spellings and a few loanwords Wiktionary does not list (โอ้ `ôo`,
เย้ `yée`, ณ `ná`, งี้ `ngíi`, หล่ะ `là`, เบบี้ `bee-bîi`), written for Lyrica in the
same conventions; Wiktionary takes precedence, and a unit test checks every
single-syllable tone against consonant class, tone mark and live/dead syllable (mai
tri reads high and mai chattawa rising on any consonant, as informal spellings use
them). An informal spelling is read as spelled (หล่ะ `là`, not ล่ะ `lâ`). Loanwords are
only added when spelling fixes their tones, because Wiktionary records actual loan
pronunciation (เมาส์ `máo`). A silenced letter the segmenter splits off (`แดน|ซ์`)
joins its word without adding sound.

Stretched spellings read as the plain word and keep their letters in the segment:
a repeated ะ/า/ำ, three or more of the same consonant (มากกกก `mâak`, ดีจังงง), four
or more อ, three อ at the end of a run (เธอออ), and a doubled last letter left
without a reading (รักก, อืมม). Before this the segmenter read the extra letters as
words (มากกกก as มา + กก + กก). A doubled consonant with its own reading stays a word
(งง `ngong`), and อ meeting itself across words is kept (รอออก). แ typed as two เ is
read as แ, and each further ๆ repeats the word once more (ไม่ๆๆ).

On a subtitle-frequency sample, 85% of the 2,000 most frequent Thai tokens have a
reading (93% weighted by frequency); the rest are almost all transliterated foreign
names, which stay without a reading because their tones do not follow from the
spelling. Any other word with no entry is `unresolved`, never guessed; Latin text and
digits are `verbatim`. Both data files are bundled with the song-library function.

## Arabic Latin reading line (generated)

`ar-latin` is the only generated profile (`generated: true`). Arabic lyrics are unvowelled
and sung in a dialect, so no dictionary can read them: a model writes one reading per Arabic
word, once per lyric source, in the variety the song is sung in. The annotation adds
`dialect` (`egyptian`, `levantine`, `gulf`, `iraqi`, `maghrebi`, `sudanese`, `yemeni` or
`msa`). Words are letter runs cut by the server (`arabicSegments` in
`api/utils/arabic-readings.js`); Latin words, punctuation and digits are `verbatim`, and a
line's text is its readings joined with the source's own spaces, with Arabic punctuation and
digits in Latin form and direction marks and tatweel dropped. The spelling scheme and its
rules are in the request's instructions: ’ for ع and pronounced glottal stops, kh/gh/sh,
doubled long vowels, the singer's dialect consonants (Cairo `gambi`), `il-`/`al-` with
assimilation. The parser refuses a reply that misses a word or uses anything but lowercase
Latin letters, ’, hyphen and space, after folding scholarly letters (ā ḥ ṭ), accents and the
single-meaning Arabizi digits 2 3 5 6 7 into the scheme.

The first request for a song queues one job (`pronunciation_jobs`, migration
`045-generated-readings.sql`) and answers `202 {state:"running"}` with `Retry-After: 5`; the
job runs after the response and stores the annotation in `pronunciation_aids`, where every
later reader gets it with `200 {state:"ready"}`. The source language compares as BCP 47
canonicalizes it, so the detector's `arb` (Arabic script) is `ar`; `ar-Latn` (Arabic in Latin letters)
is refused as an unsupported direction. A song that cannot be read (not Arabic
enough, over 350 lines or 600 distinct words, or a privately registered selected source, which starts
no paid work without its owner's consent), a closed budget or cap, the database switch off
(`song-library-admin.js disable`), or a job that failed three times answers
`200 {state:"unavailable"}`; the app then shows no reading line. A refused reply retries at
once while the reader waits, later failures back off, and a refusal or a changed provider
configuration is final. A provider error reply refused before any work (400, 401, 403, 404, 413, 422,
429) is settled at no cost; a timeout (408) or a server error may have run and stays unknown. A rejected
key or a missing model (401, 403, 404) is a configuration change that switches paid work off, also when
it arrives after its lease expired; other errors retry. Jobs record no reader.

Spend is the `pronunciation` kind in `library_spend_operations`, reserved from the request bodies
(their bytes as an input-token bound, plus the output cap of 2,000 + 40 tokens a word per part)
and settled from usage, inside the Song Library budget. A reservation is about five times the
spend: a 60-word song reserves about $0.40 and spends about $0.08; 300 words reserve about $2.20
and spend about $0.40. Readings share the budget with translations and Study, so one reading runs
at a time, readings still held (running, or parked on unknown spend) plus a new reservation may use at
most half the emergency daily cap (else the song waits an hour, `reading_holds_exhausted`), and a song
whose reservation alone is more than half the emergency daily cap
(`configure-emergency --daily-usd`), or more than the whole emergency monthly, daily or monthly budget, fails as
`reading_reservation_too_large` instead of waiting:
with the $5 default that is about 300 distinct words; reading every song up to 600 words needs an
emergency daily cap of about $10. "Too large" is measured against the budget when the job is claimed: a
song failed while a budget was lowered stays failed after it is raised again, until
`retry-pronunciation` requeues it. `LYRICA_GENERATED_READINGS_DAILY` (default 20) and
`LYRICA_GENERATED_READINGS_MONTHLY` (default 200) cap new jobs.

Spend the provider may have charged without reporting it (a timeout, a server error, a worker
that died and whose lease any later poll expires) stays held at its reservation and parks the job
as `unknown`: nothing retries it automatically. Before anything is sent, each part's request id
(`lyrica-reading-<operation>-p<n>`, sent as `X-Client-Request-Id`) is written to `pronunciation_parts`;
the parts that come back add their response id and spend. A worker that died leaves the request ids and
`submitted_at`, which locate its calls in the provider's records. An operator reconciles from the provider's usage records:

- `pronunciation-jobs` parks every expired lease, then lists jobs that are not ready and unresolved
  spend, with the parts and `submitted_at`.
- `settle-pronunciation-spend --apply --id <operation> --actual-usd <amount>` settles a hold, parking
  its lease first if it expired with nobody polling; a hold whose worker may still be running is refused.
- `retry-pronunciation --apply --id <job>` requeues a failed job, or a parked one once its
  spend is settled.

A late reply from an expired worker settles its own spend; if its job was parked on that spend
and the reply read the song, the reading is stored.

A long song is read in parallel parts of at most 60 words, each seeing every line of the song.
Every part decides the variety from the whole song; parts that disagree fail the attempt, and a
billing signal from any part (a changed configuration, a refusal) decides the song's failure.
Removing `ar-latin` from `LYRICA_PRONUNCIATION_PROFILES` stops new work.

The model and recipe were chosen by a blind review in the app repository
(`evaluation/translation/ARABIC_READINGS_RESULTS.md`): Luna at every effort misread verb person,
address gender and register on four or more of nine songs, Astra at medium effort was judged
useful on all nine. A changed prompt bumps `ARABIC_READING_RECIPE`, which changes the engine
version and so the pronunciation key: stored readings are regenerated on the next request.
