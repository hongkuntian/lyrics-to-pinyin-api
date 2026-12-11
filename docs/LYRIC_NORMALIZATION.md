# Lyric annotations and vocal text

The shared `cleanLyrics` path uses `lyric-annotations-3` to separate recognized
production credits and performer cues from sung text before romanization. It
does not delete arbitrary interior colon-containing lines, deduplicate refrains, rewrite
words, or move a cue's timestamp onto a vocal line.

Production roles have explicit Chinese and English aliases. Rights and release
roles also use a complete-label grammar: recording/composition scope lists,
copyright duties and entities, and joint/exclusive production, publishing or
distribution activities compose without adding individual compound labels.
For example, `词 + 版权 + 管理 + 方` and `(录音作品 + 及 + MV) + 版权`
are credits. In the interior, unconsumed sentence text keeps a colon row readable. The same
grammar and fixture corpus run in native display cleanup, including offline
saved sources. Credits remain in Song details; their extraction never shifts a
retained vocal timestamp or reassigns a saved occurrence ID.

Interior production labels must consume the whole label and refer to one role.
Unknown suffixes and ambiguous interior chorus text remain readable. Performer labels can use names from
verified artist metadata, explicitly supplied performer identities, or the
reviewed artist roster in `api/data/lyric-performers.json`. The roster is scoped
to the group, not one song. Complete combined labels require every member to
match. Unknown aliases can also be inferred within one document, never added
to a global artist roster: at least two compact name-shaped labels must recur,
appear on at least four rows, and switch labels at least twice. They must either
cover at least half of eligible nonempty rows or supply two switches between
continued turns: a cue immediately followed by an unlabelled vocal row. In the
sparse case, only aliases present in those continued turns qualify. Metadata,
multiline rows and adjacent colon rows cannot supply continuation evidence.
This covers the sparse `Yumi:` / `Miko:` verse labels reported in a 我知道 / BY2
screenshot without a group/name exception. The shared corpus uses authored
words and timestamps in the observed layout; provider identity and the installed
app build were not established by the screenshot.
Each unknown alias needs two distinct sung bodies or a
standalone marker; repeating the same refrain is not independent evidence.
Han labels use the existing compact personal-name grammar; other labels require
a capitalized single-token name shape. Combined labels cannot bootstrap
inference and every component must qualify independently. These checks identify performer cues, independently of the more permissive
edge-credit heuristic described below.

Generic chorus/gender cues require a confirmed named-performer cue or paired
male/female cues in the same document. This includes standalone `男：` / `女：`
rows without moving their timestamps onto following vocal rows. Canonically
stripped vocal bodies never participate in new cue inference or get stripped
again. Native display applies the same evidence rules to cached/offline lyrics,
preserving the raw rows, timing and source/learning identity. Printed cues flag
only contaminated sources for the existing immutable-source refresh path; no
selection-version bump or background translation regeneration is required.

Production labels can list multiple complete roles with `/`, `&`, `+`, `、`,
`及` or English `and`. Every component must independently be an unambiguous
production role; in the interior, an unknown or spoken component preserves the entire row.
Engineering duties compose recording/mixing/mastering with processing or
production terms. Artwork roles compose cover/visual/poster/packaging/video
subjects with design, illustration, coordination, editing and production duties.
This recognizes `混音/母带处理` and `封面设计` without song-specific rules.
In the interior, a single backing-singer name still requires corroborating
production rows; `和声：一起唱` remains sung text even beside a credit block.

Instrument and engineering roles also accept bounded production modifiers:
numbered sections such as `1st Violin` and `3rd Violins`, principal/lead/solo
instruments, assistants, recording engineers, technicians and contractors.
Chinese instrument roles compose with production duties such as `弦乐 助理`
and `弦乐录音助理`. The complete label must match this grammar; an unknown
interior colon label, a name-like body or proximity to credits alone is insufficient.
`C.Bass` is accepted as a contrabass label. An anchored ISRC row retains the
12-character code even when the provider splits its final five digits with
extra hyphens, as in `ISRC：TW-C23-04-007-06`. Credit extraction never edits
the retained lyric text, timestamps, or measured YRC segments.

`metadata.lyric_structure` is an additive response field containing the
normalization version, performed source rows, performer cue annotations, performer
identities, and one occurrence per visible lyric row. Each occurrence preserves
its source row index, original text, removed prefix, clean text and explicit turn
metadata. Source timestamps are evidence; visible timestamps come from the
vocal rows and may reflect a separately verified timing correction. Repeated
normalization preserves the same mapping and cannot strip a second apparent
speaker prefix from already-cleaned sung words or reclassify a stripped vocal
body as a production credit or instrumental marker.

When a classified performer prefix is removed, measured word and syllable cues
are projected onto the unchanged lyric suffix. Cues wholly inside the label are
dropped; retained UTF-16 ranges are rebased, including nested syllables. A cue
spanning the label and sung text keeps its measured interval. Row timestamps,
line ends, every retained cue interval and provider timing revision stay exact;
cleanup never interpolates or rescales them. Invalid source cues or grapheme
boundaries fail closed, and ordinary text edits cannot authorize this projection.
Incomplete measured responses keep the existing five-minute cache lifetime so
normal library lookup can recover previously stripped timing without rewriting
historical documents or changing recording identity.

Song-library documents validate the mapping against their exact response rows.
Translation receives only vocal occurrences and their performer context, not
production credit rows. Singer and narrator remain distinct; translations keep
turn metadata but their display text has no singer prefixes. Original sources
and normalization structure contribute to the document identity, so translations
for different row layouts cannot attach to each other.

The existing song-library API v1 still ties `sourceText` to the visible row and
`startsTurn` to a printed prefix. Its responses therefore project normalized
documents onto the clean vocal rows with empty printed prefixes and no printed
turn starts. Translation replies use that same view. The full annotation mapping
remains in `response.metadata.lyric_structure`; the canonical stored document and
model input keep real performer turns. Native display validates that canonical
row/prefix evidence before exempting a projected vocal body from credit cleanup.
An inherited public speaker ID without a removed prefix does not exempt a row. IDs and hashes identify that canonical
document, independent of its API view. Existing clients remain compatible without
requiring a coordinated rollout of the saved-translation feature. Legacy documents are reprocessed into clean revisions by the explicit production migration; old IDs retain retirement records, not raw lyric payloads.

The response selection revision is `lyrics-selection-2026-09-30-storefront-1`.
Backend cache keys also include the normalization version. Native memory/disk
cache admission and durable song-library lookups use the matching revision;
older results remain readable during rollout but must be refetched rather than
recertified as current. Changes to occurrence structure or selection semantics must update these
versions together. Corrections that recognize additional production-role
combinations use the existing embedded-credit stale-source checks to refresh
only contaminated caches and reject new generation from their old immutable
documents; unaffected sources keep their identities. Existing translations are not regenerated in the background.

## Verified recording

Apple recording `1835909383` (TOP Debut Boy Group, 流星雨, 271.291 seconds)
matches NetEase `2734065329`. Its captured source has 67 rows: 18 production
credits, 12 standalone performer cues and 37 vocal rows. All 37 retained texts
and timestamps compare exactly with the reviewed vocal rows; the first vocal
timestamp is 17.03 seconds and the last is 252.76 seconds. This verifies cleanup,
not a new audio-alignment judgment. Live source bodies stay in ignored artifacts.

The committed regression fixture preserves label syntax and timestamps while
replacing sung words and credit values with original test text. Additional tests
cover bilingual aliases, combined and bracketed performers, ordinary colons,
clock times, unknown names, repeated lyrics, source mapping, translation turns,
cache migration and existing reviewed recording/timing repairs.

Sources: [Apple recording](https://music.apple.com/us/song/1835909383),
[NetEase source](https://music.163.com/song?id=2734065329),
[group's release announcement and members](https://www.weibo.com/7854957897/PEC5ClzmX).

Production credits live only in `song_details.credits`, persisted separately in `lyric_document_extras`. Source arrays contain no credit copies. Repeated Chinese^English pairs use the separate aligned `provider_translation` structure. See [source recovery](SOURCE_CONTENT_RECOVERY.md) for migration, refresh and listening gates.

## Corroborated performance credits

In the interior, compact Chinese personal names following 男声, 女声, or 戏腔 require corroboration: verified performer metadata, two adjacent distinct roles naming the same person, or two neighboring confirmed credit rows. A single backing-vocal name can also qualify at either edge of that block. Traditional labels normalize only for comparison. Unconfirmed interior names and sung chorus phrases remain performed text. Canonically separated performer-cue bodies remain protected at every position. Extracted credits stay in Song details; source rows, romanization and new model input contain only the retained vocals, with unchanged timestamps and repeated words.

The reported 倔強 / Mayday and 从前说 / 小阿七 screenshots add complete
song-producer, audio-editor and artist-coordinator aliases. Mixed Han/Latin
interior backing-vocal names and named choir teams qualify only inside an uninterrupted
credit block with at least two confirmed production rows. `合唱` remains ambiguous;
a single anchor or an intervening sung row cannot corroborate those candidates.
The coordinator's visually wrapped contributor remains one source credit.

Cached responses containing recognized embedded credits revalidate through the existing recording-bound acquisition path, including Spotify memory/Redis and durable documents. This is a targeted repair under the existing selection contract. Reacquisition creates a new immutable source identity; saved translations are never remapped or regenerated automatically. The native projection keeps older copies readable offline without changing their source IDs/hashes and requests a throttled refresh for the newly recognized performance block. Clean sources with credits only in metadata do not trigger that refresh.

New translation or Study reservations against a legacy source that still embeds credits return `source_revision_superseded` before reserving allowance or invoking a model. Existing saved results and already reserved jobs keep their normal reuse/recovery paths.

## Qualified vocal production and recording codes

Assistant-production roles have equivalent Chinese/English labels. Vocal
production uses complete composed labels: a vocal role (harmony, backing vocals,
choir, 和声/和音/合声/伴唱/背景人声/合唱) plus an arranging task, or an explicit
guest modifier plus a vocal role. This recognizes forms such as 制作助理,
和声编谱 and 友情大合唱 across contributors and recordings. Traditional script,
spacing and equivalent bilingual assistant labels are compared without rewriting
retained words. Interior chorus/backing-vocal cues retain their existing corroboration
requirements; unknown interior suffixes and colon prose remain lyrics.

A complete standalone ISRC also qualifies without an `ISRC` prefix. Recognition
uses the [IFPI code structure](https://isrc.ifpi.org/images/downloads/ISRC_Handbook.pdf):
two letters, three alphanumeric characters, two year digits and five designation
digits, with supported display hyphens. Width normalization is comparison-only.
Partial codes, numeric barcodes, codes embedded in prose and multiline rows do
not qualify. The code remains in Song details under the `ISRC` role; it never
becomes recording-match authority merely because it appeared in a lyric source.

These rules apply at any row position and share normalization, cache refresh
and generation-preflight classification. Retained vocals keep their order,
timestamps, word timing and canonical performer mapping. Valid performed-prefix
evidence protects a sung body even when it spells one of these metadata forms.
The existing revisions remain unchanged: contaminated cached sources are
reacquired into new immutable documents, without mutating saved sources or
regenerating translations. Existing offline app copies need a lyric reload to
receive this backend cleanup.

## Provider notices and bracket preservation

`api/data/lyric-notice-policy.json` is the authoritative version-1 declarative
notice policy, mirrored byte-for-byte into the app. Both runtimes compare whole
rows after NFKC, Traditional-to-Simplified conversion, lowercase and whitespace
removal. Comparison never rewrites retained lyrics or removes punctuation.
The short ownership/use prohibition reported in the 冬眠 / 司南 screenshot,
`(版权所有，未经许可请勿使用)`, also qualifies as a complete notice. Its grammar
allows bare text or one balanced pair of round parentheses, including script
and width variants. It does not remove arbitrary parenthesized lyrics, malformed
wrappers, quoted text, sung suffixes or multiline rows. The source provider item
and installed app build remain unverified; the mirrored corpus retains the
observed row separately from synthetic variants and preservation cases.

Rows containing CR, LF, VT, FF, NEL, LS or PS are not notices. At most one
balanced outer pair from the policy's `wrappers` list (`[]`, `【】`, `「」`, `『』`)
is admitted, before script conversion, because `chinese-conv` turns `『』` into
`‘’`. Any wrapper character left inside the row preserves it, so malformed,
mixed, nested and inner-quoted forms stay readable. Round parentheses remain meaningful inside the legal
use-action clause. Arbitrary bracketed words, background vocals in parentheses,
unknown English/Japanese/Korean notices, quotations and sung copyright prose
remain readable under the notice classifier. Notice recognition uses no
row-position, timestamp or first-N heuristic; edge colon credits are separate.

The Chinese rights grammar consumes an optional formal rights holder, missing
permission or authorization, a prohibition and a bounded list of explicit use
actions. The holder became optional for QQ's 全世界的雨 (707587181), which opens
with the bare `未经许可，不得翻唱或使用` (owner decision BC-D2, 2026-12-10);
an informal holder (`未经你的许可不得使用`), another verb of consent (`未经允许`)
or a sung object (`不得翻唱你的梦`) keeps the row. Owner decision BC-D3
(2026-12-10) widened it to the forms a read-only scan of the stored library
found: the whole row may sit in one balanced pair of round parentheses
(`（未经许可，不得翻唱或使用）`, 烟火人间 QQ 419547411), `著作人` is a holder
(会开花的云 QQ 403408268), a full stop may separate the two clauses (请先说你好
QQ 216124830), and `混音` is a use action. `使用或发布` may close the
parenthesized enumeration. The exact AI-training sentence ending `违者必究`
(借名入局 QQ 733310197) may follow any complete permission/use clause, with or
without a full stop before it. Doubled or unbalanced parentheses, a sung
suffix, `。` between the clauses, other AI wording and `违者必究` alone keep the
row. The
longer declaration form consumes the rights-reservation clause, the same
permission/use clause (including an optional parenthesized action enumeration),
and an optional exact AI-training prohibition sentence. The existing complete
owner declaration remains recognized. Unconsumed prose preserves the entire
row; the former `本作品声明 ... 著作权 ... 权利保留` wildcard rule is removed.
Promotion recognition is limited to evidenced campaign templates: `银河计划X星斗推`
with normalized X/×, script, width and spacing; Kugou's `酷狗音乐人•星曜计划`
(with `•`, `·` or `・`) and `听歌就在中国酷狗*星曜计划`; and NetEase's
`网易云音乐特别企划“<series>”` with a 1 to 12 character series name. Unknown A×B
rows and other campaign wording remain lyrics.

The owner's 云之羽 / 张杰 report (QQ 433696029, 2026-12-10) showed
`「未经著作权人许可 不得翻唱 翻录或使用」` in corner quotes. A read-only replay of
the 1,152 stored documents found that sentence in corner quotes in 7 documents,
the Kugou template in 6 and the NetEase template in 1, each on its own row
beside credits. The former preservation case `「未经著作权人许可不得使用」` is now
hidden; sung corner quotes (`「我只能 错过你」`) stay. Production-role credits continue to use their separate complete-label
grammar, including English role labels.

`tests/fixtures/lyric-notice-grammar.json` separates observed rows, each with
its provenance, from synthetic regression variants (`hidden`) and adversarial
preserved rows (`preserved`). The two screenshot rows are from a screenshot
headed 五十年以后 / 海来阿木; its raw provider ID and
duration were not verified. The longer rights row was printed from the
[NetEase item 3425563499 lyric endpoint](https://music.163.com/api/song/lyric?id=3425563499&lv=-1&kv=-1&tv=-1)
at 4.99 seconds on 2026-10-22. The BC-D2 and BC-D3 rows come from the QQ
items and the stored Kugou document their provenance names. Only the printed
notices are retained here, not raw source payloads or song lyrics. Every
unobserved variant is synthetic.

The same classifier removes notices from visible lines and canonical source
rows before romanization, source hashing and model input, and detects stale
embedded metadata in caches and generation preflight. Notices do not become
contributor credits. Notice-only responses are missing text, not instrumentals.
Recognized complete wrapped instrumental markers remain a separate rule;
unknown section labels such as `[Verse 1]` are preserved, while `[Chorus]` is removed as a standalone singer cue. LRC
parsing consumes only leading valid timestamp syntax and whole recognized
header rows, preserving unknown brackets and inline bracketed words. Existing
fraction, repeated-timestamp and invalid-second behavior remains covered.

Verified raw performer cues are resolved before metadata classification. A
stripped performed body is protected on subsequent passes only by a valid
canonical row/prefix/annotation mapping. Every cue annotation must also name its
referenced performer through its captured source label, canonical name or
reviewed aliases; an unrelated standalone label cannot borrow a speaker ID.
Generic cue aliases retain their explicit All/Male/Female identity. Uncorroborated
custom aliases retain separate compact speaker labels. An unchecked prefix or inherited
speaker ID cannot exempt a notice. Selected-source previews carry optional
`candidate.lyricStructure` only when validated removed-prefix evidence exists.
Admission validates it against the exact previewed words, freezes the candidate,
then binds it as `selectedSourceCapsule.lyricStructure` in the immutable
`sourceHash` and projects it as `response.metadata.lyric_structure`. The validator
requires the response metadata to equal the bound capsule mapping. Existing
selected documents without this additive field keep their identities and public
speaker projection. Selection still binds the ordered visible bytes through
`expectedTextHash`: admission never cleans words after that hash, and changed or
still-contaminated choices return `selected_source_changed` for reselection.

`lyric-annotations-3`, the automatic selection revision and the selected-source
revision are unchanged. Targeted stale-source detection reacquires a new
immutable document while leaving old stored sources and saved results readable.
New translation and original Study against a contaminated old source fail before
allowance reservation or model invocation. There is no bulk migration or
background regeneration of saved content.

## Shared production-credit policy

`api/data/lyric-credit-policy.json` owns the version-1 complete-role aliases and
bounded role grammar executed by `api/utils/lyric-credit-policy.js`. The native
app mirrors it at `Lyrica/lyric-credit-policy.json` and executes the identical
`production-credit-grammar.json` corpus. Before publishing a policy change, run
`python3 scripts/check-lyric-credit-policy.py --backend-root /path/to/lyrics-to-pinyin-api`
from the app checkout, then run both runtimes' tests. The parity check is
read-only and does not introduce external dependencies into `npm test`.

The 左手指月 / 萨顶顶 screenshot supplies eight orchestral, recording, studio and
distribution labels in the corpus's `orchestralScreenshotCredits`; its exact
provider item and recording duration were not established. Other variants are
authored regressions. Rules match complete normalized roles, including compounds
whose every atom is recognized, rather than contributor/title blacklists or
arbitrary interior colon rows. Ambiguous interior vocal labels retain their
existing protection; verified performed bodies remain protected everywhere.

Fresh sources extract these credits into existing `song_details.credits` before
pronunciation and translation context. Current-revision contaminated stored
sources use targeted reacquisition with a new immutable identity; old documents,
hashes and saved results remain unchanged. Native cache/offline projection uses
the same policy, retaining credits in Song details and preserving original source
IDs and timing. Neither the selection revision nor annotation revision changes,
and saved translations are not silently regenerated or rebound.

## Performance and programming credits

The 後來的我們 / Mayday screenshot exposes four missing production-role forms:
`钢琴 / MIDI编写`, `Sound Produce`, `弦乐演奏`, and `和声演唱`.
They are retained in `maydayScreenshotCredits`; the last contributor row is
partially covered by the player in the image. The provider ID and installed
build are unknown. Native demos use the visible credit text, original practice
vocals and authored timestamps, not a claimed capture of the recording.

Instrument roles now compose with performance/player and programming duties;
MIDI, computer and synthesizer roles compose with writing/programming duties;
sound, music and audio roles compose with production duties. Explicit backing
vocal performance labels such as `和声演唱` qualify without a name-shape test
or neighboring credits, including long rosters, stage names and affiliations.
This deliberately broadens role recognition rather than adding song/name rules.
In the interior, ambiguous chorus contributor rosters still need corroboration, and
full-label matching preserves ordinary prose and unknown role components. Verified performed bodies
remain protected. The shared corpus checks credit blocks at the beginning,
middle and end, sung neighbors, repeated normalization and unchanged vocal timing.

Both fresh backend cleanup and native cached/saved projection execute this
policy. The existing targeted refresh handles newly detected credits; immutable
source IDs and saved translation bindings are preserved, without a bulk reset.

## Colon blocks at the lyric edges

At the user's request, the head and tail of a document use a more permissive
heuristic: scan inward through consecutive single-line `label: body` or
`label：body` rows with nonempty text on both sides. Neither the label nor the
contributor needs dictionary recognition. Blank separators, recognized credits,
notices, headings and instrumental markers do not stop the scan. An ordinary
lyric row or verified performer cue stops it. Existing performed-body evidence
continues to protect source text. A document consisting only of unknown colon
rows has no identifiable lyric body, so this fallback does not erase it.

This intentionally accepts that an unmarked sung colon row at an edge can be
classified as metadata. Interior colon rows still use the role-specific rules.
No first-N count, timing cutoff, contributor-name test or known-credit neighbor
is required. Extracted rows remain in Song details. The same classifier drives
fresh normalization, targeted cache refresh and generation preflight; native
projection also handles offline saved sources without rebinding their IDs,
word timing or translations. `edgeColonCases` covers both edges, single rows,
metadata separators, interior speech, performed prefixes and repeated cleanup.

### One-letter labels inside an edge credit block

QQ's 云之羽 opens with 23 credits, one of them `萧：丁晓逵`: the bamboo flute (箫)
written with the surname 萧. The single-Han singer rule read it as a cue, kept
`丁晓逵` as a lyric under speaker 萧, and the protected cue stopped the head scan
before `和声编写/和声`, `vocal工程处理`, `总监制` and `音乐出品发行`.

`weakCueIndices` marks a protected printed cue as weak when its label is one Han
character, no document alias (credited, roster, reviewed, inferred or generic)
names it, the letter labels no other row (each `/`, `／`, `&` or `、` part counts),
and the row has text on both sides of its colon. `lyricCreditRoles` takes a run
of weak cues, with blanks, notices, instrumental markers and music notes between
them, as credits only when the first row inward after the run is a recognized
credit or the opening heading, and only when the sheet has another lyric body
(music-note placeholders don't count). An unknown colon row past the run may be
sung, so it does not close the run. Otherwise the scan stops as before; without a
weak cue to demote, the edge scan decides exactly as before. Canonical performed
bodies stay protected.
`hasEmbeddedLyricCredits` uses the same sets, so a stored document asks for the
targeted refresh. The app mirrors the rule in `LyricDisplayContent`.

The report also added observed roles to `lyric-credit-policy.json`: `总监制`,
`音乐总监制`, `项目统筹`, `总统筹`, `总策划`, `企划`, `和声编写/和声`, `箫`,
`单簧管`, `人声`/`vocal` `工程处理`, `出品发行` and `营销推广`, with their English
labels. `萧` is not a role because it is a surname (萧敬腾).

Reach (offline replay, 2026-12-10): 17 of 1,152 stored documents change, 45 rows
hide, none appear, and no sung row hides. All 17 ask for the targeted refresh;
15 did not before. The shared `performer-cue-grammar.json` cases keep cues on the
first and last sung rows, recurring letters, credited one-letter singers, `合`, a
`萧`/`杨` duet, a cue before an unknown colon row and a cue that is the only body.

## Singer cues and opening song titles

Singer labels are not displayed lyrics. Generic labels (`男`, `女`, `合`,
`合唱`, `Chorus`, `Male`, `Female`, `All`) and single-Han abbreviations such as
`光` and `曹` no longer require repeated turns or a known artist alias. Explicit
production roles such as `词` and `曲` still classify as credits. Standalone cues
disappear; inline cues retain the sung body. Corroborated contributor rosters
keep their existing credit classification. This cue pass precedes the edge-colon
fallback so a final singer-prefixed lyric cannot be discarded as a credit.

Remove one first nonblank song header, allowing preceding metadata: either the
matching bare title or the matching title followed by a separator and contributor
text. Contributor aliases need not match the catalog spelling. Later title
occurrences remain sung text. A backend `Recording` credit records that the one
opening header was already removed, preventing a second cleanup or native
projection from consuming the next sung refrain. Title matching preserves
recording-version distinctions. In the `title - contributor` form (either
order), a soundtrack description the title parser recognizes, bracket or dash
([LYRICS_SELECTION.md](LYRICS_SELECTION.md)), is set aside on both sides: QQ's
`石楠小札 (《玉簟秋》电视剧燃心守护曲) - 丞磊` heads 石楠小札, and the credit
block after it is then an edge colon block. Set aside that way, the
contributor side must be the song's own credited names joined by credit
separators, each a whole name optionally followed by a bracketed romanization
(`孙楠 (Sun nan)/韩红` for 孙楠 & 韩红), in either order. A romanization is the
Han name's toneless pinyin, with the surname reading of its first character
(`单依纯 (Shan Yichun)`), read as written and in Simplified script
(`單依純 (Shan Yichun)`); `孙楠 (Uncut)` is not one. The names are the provider's structured
credits (QQ's singer list, NetEase's Spotify credits), never split: `Earth,
Wind & Fire` does not lend `Fire`. A source without structured credits (LRCLIB)
offers only its whole artist label. Anything else stays a lyric line
(`石楠小札 - 粤语主题曲 - 丞磊`, `石楠小札 - 丞磊 (伴奏)`, `- 丞磊 (Live)`, another
name, or a sung `X - 我还在等你`); the exact title keeps any contributor side. The parser never recognizes a
description that names a rendition (`粤语主题曲`, `主题曲 钢琴版`), so such a
heading, any other bracket and versions still have to match; a heading that
quotes a work the title's descriptions do not name is another song's and
stays; a bare first line still needs the exact title. A title with trailing
edition annotations (the closed `Live`/`Remaster`/`Mono` grammar of
`editionAnnotation`, plus `重制版`/`重製版`) is also headed by its plain name,
only beside the song's own credited names: `一剪梅 - 费玉清` heads
`一剪梅 (重制版)`. `一剪梅 - 费玉清 (伴奏)`, another name, another annotation
(`钢琴版`) or a bare `一剪梅` stays a lyric line.
Kugou's own header filter applies the same rule. Cached raw headings and cues
trigger targeted source cleanup and hide immediately in native projection;
native projection still compares the exact title, so a cached described heading
stays visible until the backend source is refreshed.

The shared `performer-cue-grammar.json` corpus includes the reported `少年`
bilingual duet header and sparse `光`/`曹` cues, bare titles, standalone cues,
repeated cleanup and unchanged timing. Native Karaoke/Study fixtures use authored
timestamps, preserve source and word-offset identity, and do not prove alignment
to the actual recording.

Complete NetEase musician-attribution rows and complete cash/traffic incentive
campaign rows are provider promotions under the shared whole-row policy. Unknown
platform labels, appended prose, malformed wrappers and verified performer cue
bodies are preserved. Filtering happens before timing qualification and source
hashing; non-vocal out-of-duration footers cannot make every vocal line
unsynchronizable. Existing documents containing those notices are selectively
refetched through `lyricSourceNeedsRefresh`; immutable old documents and jobs
remain intact. Vocal wording/timestamps are not shifted and Spotify
`synchronizationEligible` still requires every retained vocal row to be timed.
