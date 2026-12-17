# Automatic artist identity enrichment

## Discovery before a provider candidate exists

`artist-discovery.js` fills the bootstrap gap when an international artist name
finds no plausible native provider candidate. An untimed/line-only candidate
starts optional identity discovery alongside the remaining provider searches.
The existing Wikidata snapshots are reused first. Otherwise the resolver follows
the exact Spotify artist URL to a unique active MusicBrainz artist, verifies its
reciprocal URL ID, and follows its unique Wikidata link only when that entity's
nondeprecated MusicBrainz claim points back to the same artist. Conflicting
Spotify claims, search-hint aliases, ambiguous links and malformed names abstain.
The requested artist spelling must occur in the verified names. No person-name
search or maintained artist-name mapping is involved.

When an ISRC is available, an optional Apple catalog lookup can also discover
localized names. It requires the original title/album, duration within 0.5 s,
version/rating agreement and consistent complete Apple artist-ID sets across
localizations of the same song ID. Multiple contributors need a unique exact
name assignment; a sole contributor is anchored by the matching recording.
Apple only supplies search metadata. The Spotify request, independent lyric
source and immutable document identity remain unchanged.

The continuation searches, for each contributor, one verified name other than
the observed one: the first with a character Unicode assigns to a script the
title also uses, else the first with any non-Latin letter, else the first
other name. Punctuation that several scripts share does not count. The katakana
middle dot (・) is listed under Han in Unicode's Script_Extensions, so before
2026-12-13 a Han title chose `ジェイ・チョウ` over `周杰伦` (Wikidata names are
sorted, and katakana sorts first) and QQ's Smartbox, searched under it, listed
nothing for 聽媽媽的話 (Spotify 4GKpv9f2Rqa9rThTJVivSM).

One bounded native-name continuation searches all eligible providers. Verified
MusicBrainz/Wikidata snapshots retain the entity's current NetEase artist-ID and
QQ singer-MID claims. QQ and NetEase can use those claims only through their
existing fresh provider-ID/profile admission rules, including exact QQ MID
echoes; a verified name without the provider evidence is insufficient. LRCLIB
can use the verified aliases only with matching album, duration within 0.5 s,
complete uniquely assigned contributors and all ordinary recording gates.
Its alias evidence binds the complete request and raw source metadata through
cache, acquisition and save/reopen. Recovered exact lookups still collect the
search candidates before choosing, so a conflicting duplicate sheet abstains.
Unknown title suffixes, covers and anniversary recordings are not normalized
away. Provider timestamps are preserved; this does not generate word cues.

MusicBrainz discovery has a 4 s ceiling inside the unchanged 16 s request
deadline. All MusicBrainz requests share a process gate and, when Redis is
configured, a shared NX lease at 1050 ms intervals. A busy 503 permits one
rate-gated retry per read within that ceiling. Shared-gate failure abstains.
Positive artist snapshots last one day; confirmed missing graph links last
five minutes. Transport failures/cancellation do not become negative cache
entries. Snapshot fingerprints and acquisition-order writes preserve identity
and prevent an older refresh from replacing newer evidence. Apple recording
localizations have a bounded one-day memory cache.

The exact 愛你 Spotify recording is covered by hermetic discovery, wrong-source,
ambiguity, cache and real library save/reopen regressions. The daily live workflow
also checks `docs/research/artist-discovery-corpus.json` with the separate
`--minimum-line-timed-rate 1` gate. Its 24 line-timed LRCLIB rows are never counted
as source-positive measured-word coverage. Acoustic alignment is not established
by metadata admission or these checks.

Source contracts: [MusicBrainz API](https://musicbrainz.org/doc/MusicBrainz_API),
[aliases](https://musicbrainz.org/doc/Aliases),
[Apple ISRC lookup](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-isrc),
[Apple localization](https://developer.apple.com/documentation/applemusicapi/storefronts-and-localization).

## Provider identity admission

Each Spotify acquisition shares one identity snapshot across provider lookups,
including explicit refresh. NetEase starts that bounded lookup when a plausible
recording has different contributor labels, in parallel with its artist-profile
request. Existing identity caches and all recording/source checks remain in force.
Cancelling one provider only cancels its wait; request completion or cancellation
retires the shared work. Identity failure still permits an independent readable
source and never establishes that lyrics or measured timing are absent.

Artist names are display labels. The Spotify lyric request retains a complete
ordered `metadata.artist_ids` array, parallel to `metadata.artists`, when catalog
IDs are available. Partial or duplicate ID sets are omitted by native catalog
projection and the background observer; contributors are never dropped.

Default-mode App Remote observations carry one incomplete artist credit. Since
3 December 2026 they may also carry that credit's own ID, taken from the
observed `spotify:artist:` URI of the same App Remote artist object. The request
still says `artists_complete: false`. The ID reaches these paths only:

- LRCLIB discovery evidence (`verified-artist-discovery-1`): same album and
  duration within 0.5 s.
- QQ singer-MID evidence (`artist-id-qq-alias-recovery-1`): same album (or
  an equivalent release label, below), the ordinary recording duration bound
  and Wikidata `P10410` membership. A row
  Smartbox already found that is compatible under the observed name skips the
  identity read, including an exact-name row on another album (a
  compilation), which then wins as it does without the ID. When Smartbox
  finds only differently credited same-album rows, QQ runs its legacy search
  and the identity read together: an exact legacy row is selected without
  waiting for the identity. Before the legacy rows exist, a row the identity
  admits wins only from the sheet already fetched with Smartbox, and only
  with complete usable measured timing under the rule Spotify's own
  selection applies, judged against the Spotify title and duration. Only a
  single exact row for which QQ answered "no lyric" (code 24001) to both
  sheet requests falls back to the admitted row; an empty sheet, a rejected,
  conflicting or unavailable exact sheet, or tied exact rows fail as they do
  without the ID. For an App Remote request the identity is read before any
  detail request, so an empty or failed identity makes none (Custom mode
  keeps fresh details first, which can correct a legacy credit), and an
  unresolved Smartbox batch, which ends in a mismatch, reads no identity in
  either mode. A cached QQ source hint (from an earlier answer for the same
  recording) is admitted only as it would be without the ID; an identity
  admission comes only from the bounded search that follows a rejected hint.
  So an App Remote answer QQ admitted through identity evidence saves no QQ
  source hint (it would be refused on every read).
  Identity work on an App Remote request (the identity wait, detail requests
  for its candidates and their sheets) is optional: it does not start once
  its time is spent and ends 250 ms before QQ's provider deadline. When the
  identity admits nothing, or that work runs out of time, the result is the
  one without the ID, including a legacy-search outage. QQ stops its own
  legacy search and identity wait once it answers.
- The discovery continuation (when the first result lacks measured word timing
  or fails), which searches the identity's native names; each provider's own
  admission rule still decides.

NetEase matches an incomplete credit by its provider profile names. A row
whose sole performer's profile names miss the observed one becomes a last-resort
contender, and one identity read for the observed ID starts beside the search.
Only when both NetEase searches admit no row the ordinary way (and no bilingual
row) can that identity admit a contender, under the complete-credit rule below:
a NetEase artist-ID claim or two distinct provider profile names corroborating
the entity (a successful profile read may be reused for up to a day; a failed
one is not kept), the same normalized album and every recording gate. Ordinary
selection's vetoes stand: a tie it withheld, a row it admits but did not
choose, or a plausible row whose readable performer profile has no usable
answer (left unread by its budget, or the read failed) leaves the identity
unused. A row that cannot
pass the identity's metadata gate (another album, a request without one) is
no contender and starts no read. Tied contenders fail; the admitted rows keep
their evidence, so the measured-edition check sees every admitted edition. The wait ends before the provider deadline. Duet rows and profile names
matching more than one way stay on the profile rule, the ID adds no NetEase
search query, and an exact-ID read (`getRecording`, a cached source hint) never
admits through it, so such an answer saves no NetEase source hint. Identity
admission reports no verified credits, leaving the native-name discovery
continuation (with NetEase) in place. The equal count is against the one
observed name, not the track's full credit list: a Spotify duet observed by its
first artist can take a solo row on the same album, title and duration, as the
profile rule already allows. Reported case: Spotify
`5WD10VSuBAm2YxnaiqQ3eA` (聽海, `A-Mei Chang`), NetEase `327584` credited 张惠妹
(profile names aMEI, 阿妹, 阿密特), whose measured sheet the request reached only
as a complete Web API credit before 9 December 2026. LRCLIB discovery evidence
and every complete credit require the source's performer count to equal the
request's. QQ evidence for an incomplete App Remote credit, which names one
performer of a duet, admits a source of up to three performers: each requested
name is assigned to exactly one performer, at least one through the identity,
and the others stay as QQ credits them (rule `additional`). A second way to
assign a requested name is ambiguous and abstains. Such a duet is a candidate
only when no other row is admitted (QQ `selectRecording`): a same-album row
whose performers are exactly the requested ones is selected whatever the IDs,
and the duet's sheet is not read, as before this rule. A duet is never selected
while any row without added performers is compatible with the request, even one
QQ has no sheet for, and never by QQ's early selection from the Smartbox rows,
before the legacy rows that may hold the solo exist, or after the legacy
search failed (QQ then fails as it does without the ID, unless a row without
added performers is admitted). NetEase identity
evidence keeps the equal count. Reported cases: Spotify
`3W8F4cWZ63V5SZIRIyXSBi` (`Zhou Shen`), whose only qualifying source is LRCLIB
`36930561` credited 周深 (`tests/integration/spotify-app-remote-artist-id.test.js`;
live in `docs/research/artist-discovery-corpus.json`); `2rTpQlobAboACLfHJQgPtr`
(一路生花 - Live, `Angela Chang`), QQ `358725565` credited 张韶涵 & 周深; 全世界的雨
(《八仙！》电影主题曲) (`Zhou Shen`), QQ `707587181` credited 周深 & Ella陈嘉桦.

Release labels differ between catalogs for the same recording. QQ identity
evidence (`sameIdentityAlbum`) and QQ's own edition check for Spotify requests
share these equivalences besides the same normalized album. Apple requests
and NetEase identity eligibility keep the same normalized album; the soundtrack
(`bareSoundtrackMatch`) and compared-release checks that call
`sameIdentityAlbum` apply it to any provider. The first three
(`sameReleaseLabel`) also hold for a QQ row in the localized catalog credit and
the post-miss native search; NetEase rows there keep the exact album:

- The albums differ only in how an episode is numbered, in Han numerals or
  digits: `时光音乐会 第六期` and `时光音乐会 第6期`. Only a complete
  `第…期` (集, 季, 场, 回, 话) marker is read; the rest must match exactly.
- The albums differ only in where a soundtrack names its medium around one
  quoted work: `电视剧《狐妖小红娘月红篇》原声带` and `狐妖小红娘月红篇
  电视剧原声带`. The other album must be exactly that work followed by the same
  soundtrack label. Another work, medium or label is another album.
- Both titles are live versions and the albums differ only by one trailing
  release-level live marker (`Album (Live)`, `Album - Live`, or the marker
  closing a bracketed caption after Han text and optional space, inside that
  caption's own bracket pair): `天赐的声音第三季 (第12期Live)` and
  `天赐的声音第三季 第12期`; `时光音乐会.老友记 (第十期 live)` and
  `时光音乐会·老友记 第10期`. Another episode or season is another album.
- The Spotify album is a single named after the track, whose title describes
  it (in a bracket or a dash theme description) as a song of exactly one work,
  `全世界的雨 (《八仙！》电影主题曲)`; the
  source album is that work's name followed only by a soundtrack label
  (原声, 原声带, 原声专辑, 原声音乐专辑, OST, Original Soundtrack):
  `八仙！ 电影原声专辑`. A live soundtrack, another work, an artist
  collection, or a work described as a film on a series soundtrack (or the
  other way round, in Han or Latin labels: `Original Motion Picture
  Soundtrack`, `Original Television Soundtrack`; 影视剧 and 动画 name neither)
  is another album. The medium compared is the work's own, not another
  description's (`X (《甲》主题曲)(电影插曲)` may be on `甲 电视剧原声带`); a work
  described in both media, in two parts (`X (《甲》电视剧主题曲 - 电影版)`) or in
  one (`X (《甲》电影及电视剧主题曲)`), is on neither medium's soundtrack.
- The Spotify title identifies one work and one medium. The generic 影视
  soundtrack label on the Spotify album and the 电影 or 电视剧 label on QQ
  must follow that exact work name. QQ must agree with the title's medium.
  The labels can end in 原声, 原声带, 原声大碟, 原声音乐, 原声专辑 or 原声集.
  For example, 光的方向 - 电视剧《长歌行》片头主题曲 identifies the series,
  so 《长歌行》影视原声大碟 matches 长歌行 电视剧原声带. Another series, a
  film adaptation or a release with an extra edition label stays separate.

A self-titled Spotify single whose title describes it as a song of one work
can also match a QQ row on that work's soundtrack album through the localized
catalog credit (`qqSoundtrackOfSingle`), when QQ's subtitle repeats the
single's description exactly: `同我 (《尚公主》影视剧言尚人物主题曲)` and QQ
`同我` on `尚公主 影视原声带` with subtitle `《尚公主》影视剧言尚人物主题曲`. Its
identity evidence binds that subtitle for validation on reopen.

For an App Remote single with a bare title, QQ artist identity recovery also
checks the fresh song subtitle. Both catalogs must show exactly that title,
and Spotify must use it as the album name. QQ must list one singer and the
same whole second as Spotify after truncating the Spotify milliseconds.
The subtitle must give a quoted work, 电视剧 or 电影, and a theme, opening,
closing or insert song role. The album must name the same work and medium
followed by 原声带 or 剧情原声带. The stored candidate includes that subtitle
and its identity evidence binds it for validation on reopen.

LRCLIB discovery evidence keeps the exact album.

Ordinary provider aliases remain the fast path. When a fresh NetEase performer
profile or QQ song detail cannot resolve the original Spotify credits, one bounded Wikidata lookup
can recover multilingual names by exact Spotify artist ID. The resolver first
requires a unique non-deprecated entity mapping, then verifies its current ID
claim and entity revision. It never searches for a person by fuzzy name.

Every recovered contributor must match the entity's requested spelling and fresh
native provider canonical name. An available NetEase ID claim must agree. Without
that direct ID link, two distinct provider-profile names, including the canonical
name, must corroborate the entity. A sole homonym is insufficient. Contributor
assignment must be unique and complete. Artist evidence changes spelling only;
the normal recording/version/duration/ISRC/explicitness checks remain, and this
recovery additionally requires matching album metadata. Provider artist IDs and
the original catalog artist IDs are retained in separate source/request evidence.

Automatic Wikidata recovery for QQ requires a direct non-deprecated `P10410` singer MID claim, not profile-name
corroboration. Every aliased contributor must have that exact MID in fresh
`get_song_detail_yqq` data. Search labels alone cannot authorize recovery. QQ
legacy search candidates that pass the unchanged non-artist and album gates
receive one bounded fresh-detail batch, with exact song ID and MID echoes,
before identity recovery. This also covers English credits absent from smartbox
suggestions; unresolved fresh contenders and lyric-sheet ties still fail closed.
For a solo QQ credit joining Han and Latin names, both complete names must
occur in the same verified identity and one must match the Spotify credit.
The singer MID requirement applies to this case too.
QQ numeric singer IDs, singer MIDs, native names and the original Spotify artist IDs
remain bound in the evidence through memory/Redis caches and durable library
reopen. The QQ-specific recovery policy cannot be replayed as NetEase evidence.
Snapshot capability 2 fingerprints the QQ claims; original capability-1 NetEase
snapshots retain their historical validation semantics but cannot authorize QQ.
Spotify acquisition caches include the new identity capability.

The former manual NetEase artist alias entries are removed. This mechanism is
script-independent; unavailable aliases still produce ordinary provider or
readable fallback rather than guessed identity. Second-query discovery supports
ID-bearing titles in any script without increasing the existing two-query bound.

The optional lookup shares the caller's cancellation and existing provider
deadline, with a 2200 ms ceiling of its own. It uses no retry loop. Memory and
Redis entries are keyed by artist ID and capability: positive snapshots live at
most one day and confirmed missing/ambiguous mappings five minutes. Transient
transport failures are not cached as absence. Redis writes use the existing
acquisition-order writer so an older lookup cannot overwrite a newer refresh.
Malformed, oversized, changed, future or expired acquisition snapshots are misses.
Snapshot fingerprints cover ID, entity revision, names and provider-ID claims.

Saved documents keep their accepted historical identity snapshot after network
cache expiry. A refresh qualifies new evidence independently. `artist_ids`
participates in the exact request hash; its durable document preimage is
`["spotify-document-artist-ids-1", recordingKey, sourceHash, selectionRevision, requestHash]`.
Independent source hashes and the Spotify recording key remain stable. Different
artist-ID fingerprints cannot overwrite one immutable document's request evidence.
Old jobs remain attached to their original document; identical qualified model
input may reuse work under the existing translation policy.

Verification includes multilingual synthetic identity cases, homonyms, wrong
catalog/provider IDs, ambiguous mappings and duets, changed claims/revisions,
malformed/bounded data, cache expiry/corruption, cancellation, outage fallback,
actual library acquisition/save/reopen, and a shared backend/native hash vector.
The maintained discovery corpus carries real Spotify artist IDs only when the
exact track's complete ordered contributor names agreed with the frozen request.
No title search supplied an artist ID. Live provider availability and metadata
matching are separate from acoustic or physical-device timing verification.

## Reviewed links for missing provider IDs

When the public identity graph lacks a provider ID, a verified artist link in
`api/data/spotify-artist-links.json` can supply it across releases. The link joins
one Spotify artist ID and its observed spelling to one native credit with a
NetEase artist ID and a QQ singer ID and MID. Keep each endpoint unique. Check
both spellings independently and verify the IDs on multiple distinct releases
before adding a link. No title, track ID, lyric sheet or offset belongs here.

Only QQ and NetEase receive these links. They run their normal searches and
tie handling. On a discovery miss, QQ can use its one existing retry to search
the linked native spelling when no theme-title retry applies. The original
credit remains required. A public provider ID takes precedence over a link.
The reviewed path requires one observed Spotify artist with ID, one source
performer, exact provider identifiers and native credit, matching normalized
title and release, and all ordinary version, rating and ISRC checks. QQ must
return the singer IDs in fresh details and its interval must equal the Spotify
duration rounded down to whole seconds. NetEase must be within 500 ms. The
server rechecks the link and both signatures on cache and library reads.
Keep recording-specific exceptions for independently reviewed differences
such as different playback clocks.

Checks on 2026-12-15 used these independent credits and releases.

* Spotify's English and Simplified Chinese catalog labels for artist
  `7hhBMsiz3xH2GHj7tbRpgW` were Shirley Chen and 陈雪凝. 你的酒馆对我打了烊
  (QQ 228859369, NetEase 1341964346) and 灰姑娘 (QQ 231979025, NetEase
  1956236291) identified the same performer on each service. The reported 绿色
  is a separate regression case.
* Firdhaus and 菲道尔 share the reciprocal MusicBrainz and Wikidata identity
  Q110108409 for Spotify artist `6fOqdhRNsMQqtwRwgo3NUv`. The QQ singer on
  阿拉斯加海湾 (272655698) also performed 我們都是第一次做人 (458535301).
  NetEase credited the same artist ID on 阿拉斯加海湾 (1441758913) and
  人生，起起落落落落落？ (1994534364).

## Automatic Spotify artist corroboration

On a miss or an incomplete karaoke result, a solo Latin credit with a Spotify artist ID,
a Han title and an album can use the independent Apple Music catalog. Existing reviewed
requests take precedence. This path reads public catalog metadata only. The playing
recording stays Spotify's, and the words and clocks come from the lyric provider.
There is no listener token, Apple lyric document or persistent name dictionary.

### A native name for one recording

A US search hit can lead to two language labels on the same Taiwan catalog
song. Require the same song ID and ISRC, one shared artist relationship with
the printed name in each language, and both durations within 50 ms of playback.
The English label must agree with the US search. The native title and album
must match the request together. Reject edition, guest, ISRC and rating conflicts.
Repeated editions count once only when the ISRC and performer agree. The Latin
name can reverse two whole tokens. A different spelling can also be verified
when a public identity for the observed Spotify artist ID lists both Latin names.

US search can miss an album or return an item that Taiwan does not carry.
When neither a localized credit nor a voting anchor is available, try the
title and observed artist once in Taiwan under the same deadline. Only a
single result with the exact title, release and a clock within 50 ms can
prompt a detail read. Require its native credit and ISRC, and any artist ID
it reports, to agree with both labels on that Taiwan item. The English
label must name the observed performer. Conflicting US observations of the
same release block recovery. This search supplies no votes, alternative
albums, duet credits or reusable aliases.

For a recording whose title and album match playback in **both** languages,
the public identity can instead confirm the native label and the Spotify name.
If the Spotify spelling is absent, require the same public identity to list the
native name, a one-word English catalog name matching the first of exactly two
Spotify words, and a two-word name starting with the second Spotify word. This
evidence applies only to this recording. Never use a shared surname alone.
A US search hit that supplies artist IDs must agree with the single artist
relationship in both labels.

When the credit and title match but the English album is translated, require
the native label on the very same item to match both the playing title and
album. The English album may be Latin while the playing album contains Han.
The same edition, guest, duration, rating and identifier checks apply.

Use that name only to search for this recording. Try QQ and NetEase first. Retain the
Spotify credit and its ID for admission. Public provider IDs and corroborated
provider links keep precedence. Each provider must credit one performer with
the same native name, return its IDs (including the QQ singer MID in fresh
details), and match title, album and clock. QQ truncates to the whole second.
NetEase must be within 500 ms. Unresolved profiles on a different album no
longer veto this particular NetEase match. A same-album uncertainty still does.
The private record binds both localized catalog labels and the provider
recording to the original request. Reopening checks those bindings again.

QQ can omit a single soundtrack description when both storefront labels
identify the playing release, the Spotify title names one work and medium,
and the QQ album names that work and medium. In this case the playback
album can name the work followed simply by 原声大碟 or another recognized
soundtrack caption. An album naming a different work or medium fails.

QQ can also put the work in its subtitle. For a solo Spotify singer verified
by ID or the localized catalog recording, require the same bare title, the
same film or TV series, the same role (opening, closing, theme or insert)
and the same whole second. The release must be a self-titled single with the
full theme description on Spotify, or the same soundtrack with the medium
moved from before the work to after it. A legacy QQ search row without the
subtitle can prompt a detail read on the localized retry. Only fresh details
confirm the work and role. Bind the subtitle to the saved recording and
recheck it on reopen. Other editions and the lyric comparison stay unchanged.

For a verified recording with a tight clock and complete measured timing,
compare the candidate against a line-only sheet in sung order. Fold the
written pronouns 妳 and 你 for this comparison only. Preserve every character
and timestamp in the provider's original sheet. For differences, align
normalized Unicode characters by minimum edit distance. The band allows
one edit per twenty characters of the shorter transcript, up to 32 edits.
Skip approximate alignment above 8,192 characters to bound memory and time.
Require some matching text in every line on both sides and at most two
consecutive edited characters. Reject reordered copies of the same lines.
A line break may move, and a missing syllable
need not shift the following verse.

Compare line starts at the corresponding positions in the matched text.
At least eight starts must coincide, including the beginning and one in
the final quarter. Require 90% within a second and 95% within two seconds.
Measured references and wider provider clocks keep the strict comparison
in step 4 below. Manual choices supply neither the text nor artist evidence.

After an ordinary comparison fails, the Spotify catalog retry has three
additional checks for a usable line-only LRCLIB sheet. Each requires an
independently matched recording with the same localized credit and release,
a tight duration, and a complete directly measured QQ or NetEase sheet.
Neither alternate releases nor duet recovery can use these checks.

* Ignore standalone singer headings only if both individual names appear
  with colons and the same pair joined by a plus sign appears at least twice.
  Recognize names of 2–10 Han or ASCII letters. A different recognized name
  or pair disqualifies the set. Keep at least 85% of the rows and apply
  the ordinary line comparison.
* Ignore one adjacent repetition of 3–8 Han characters within a line only
  when QQ and NetEase independently give the same shorter line, with one
  copy and at least three other characters. Require equal row counts and
  all three starts around the edit within a second of the reference on
  both providers. Apply the ordinary comparison to the remaining text.
* A line containing only the vocal sounds oh, ooh, whoo or yeah can be
  absent. Keep at least 80% of the rows and of the normalized text. The
  remainder must include Han text, match every normalized character and
  pass the stricter measured clock comparison. The provider's display may omit those sounds.

The retry evaluates sheets as they arrive. A heading or vocal-sound check
can succeed on the first measured sheet. A repetition requires the other
provider's line as well. If two complete measured sheets are already present,
this fallback leaves the choice to the ordinary matcher.
These checks never stack, initiate searches, or change the stored words.
Only one whole provider sheet can win. A measured candidate that loses
timing during formatting cannot replace the reference through these checks.

### Comparing releases when line timing already exists

For a solo App Remote observation, a matching bilingual catalog item can
also identify the native credit on a compilation, single or reissue.
Try this only after ordinary and exact catalog searches leave the same
usable, complete native sheet with line starts and no word timing.
A missing sheet, a guest or a measured reference cannot use this route.

When there is no exact catalog match, two language labels can instead
identify a release to compare. Both must name the same album, the same
title as playback, and one performer with the submitted English name and
a native name. Require one catalog recording and album after deduplication.
Use this lead only inside the comparison deadline. Ignore direct search
hits. Ordinarily QQ or NetEase must confirm the catalog album by ID,
with the normal edition, word and start checks. The quoted title in a playback
album such as 「月光」數位專輯 still goes through the edition checks.
A soundtrack can move the work from the title to the catalog album.
Require the same bare title, one named work and one medium in the title
credit. The medium can precede or follow the work in the title. When
QQ supplies a subtitle, require its usual work-first format and an exact
match for the film or series, medium and role (insert, theme, opening
or closing song). Leave other roles and orders on the reference sheet.

When both catalog labels identify a single by the song name, the playback album can
instead pair that name with one film or series. The provider soundtrack
must name that work and medium. A subtitle may describe a different
promotional use of the same work in that medium. In this case require
identical normalized words and the stricter timing check. Save and
recheck any QQ subtitle used for either match.
This lead cannot verify a singer for other songs or authorize Kugou.

QQ and NetEase can nominate other albums from the native search. Check
the whole eligible set for conflicting singer IDs before ranking. Read
up to three IDs per provider, preferring similar album names and then
title singles. If all three have identical durations, try a different
duration for the last read only at equal album rank. NetEase nominations
keep the native credit even when the search resolved a profile alias.
Exclude covers flagged during search or on the fresh comparison read.
A QQ nomination must keep its song MID as well as the
numeric ID. Refused IDs stay excluded. Use QQ's full edition descriptor
checks on both albums. For the new-songs compilation caption, accept
新曲+精選 and 新歌+精选 as equivalent trailing labels when both releases
carry the caption and the full album names before it agree. This only
permits comparing the measured sheet with the existing line timing.
Retain years, series names and edition qualifiers. Other recognized
compilation and special-edition captions can differ, and a live release
can repeat the same singer and live marker
around the same concert name. A failed read, changed listing or disagreement between
qualifying sheets leaves that provider out. Kugou can also search the
native spelling, since its results often have neither album nor singer
ID. Require the entire credit, exact normalized title, edition checks and
a clock within 500 ms. QQ and NetEase identifiers are provider-specific.
A rejected singer ID cannot grant or veto a Kugou match. The comparison runs for at most 2.5 seconds and stops 750 ms before
the existing delivery deadline by default. Format the fallback first.
Reserve two cache operations plus 150 ms for responding.

The new recording must pass the comparison above, including eight common
line starts from the start through at least the last quarter of the text.
Keep one complete measured sheet from one provider. Check the formatted
result before replacing the original, and revalidate its private provider
and playback evidence and delivered timing when reopening. This grants
no reusable artist alias and does not affect manual choices.

### Corroborating a provider artist on other releases

1. Match the requested title, release and clock within 500 ms, including any ISRC,
   edition and explicit constraints. Join US and Taiwan catalog entries on item ID,
   ISRC and clock. Require a single localized performer ID. A different given name
   needs a unanimous artist search containing the target, a shared surname, the
   same release, a clock within 50 ms and agreement from both lyric providers below.
   For an exact solo credit with a Latin catalog title, the joined Taiwan item
   may supply a Han title and album together. Never mix fields across storefronts
   or translate away guest credits, edition or explicit conflicts. A new lookup
   still needs a plausible US clock. Both spellings count as one recording.
2. On each provider, require two other distinct titles and recordings for the same
   catalog artist with the same release, edition and clock on each pair. The target
   cannot vote under either spelling or reuse a supporting provider item ID.
   A provider needs one consistent native credit and numeric ID,
   plus the singer MID on QQ. An ambiguous title cannot vote. Conflicting votes
   invalidate the provider. Public ID claims take precedence.
3. Search again by native name only on corroborated providers. Recheck the original
   request, full contributor and version gates, and provider IDs on the actual song.
   QQ normally truncates to whole seconds. NetEase must be within 500 ms. An ID-bound
   solo performance with a matching title and this tight clock can omit a trailing
   English translation of the Han album name. Keep edition labels significant.
   A bare song title can match one recognized soundtrack description when the
   provider files it on that work's soundtrack and the album and medium agree.
   Using this for the playing item requires the exact catalog artist spelling,
   a solo credit and the tight clock.
4. A complete synchronized result already in hand supplies a timing check before
   any alternate can be previewed or saved. Compare the entire normalized text
   in order. Match line starts at the same character offsets, including repeated
   verses. Require at least eight common starts from the beginning into the last
   quarter, the 90th percentile within one second and every start within two seconds.
   Only this comparison allows a duration gap up to the ordinary three-second limit,
   with matching album and catalog artist spelling. Keep one provider's whole sheet.
   Uncertain timing belongs in the app's temporary, untimed suggestion flow.

An incomplete App Remote credit can also omit a guest. A unique QQ duet or a
localized NetEase credit when the first lookup ends early may prompt a search.
The hint alone cannot admit either performer. Require the catalog's exact principal
artist, title with just that guest, release and duration within 50 ms. Storefront
translations on one item count once if the artist ID agrees. Verify the principal on
two other solo recordings. Supporting QQ intervals may round either way by less
than a second. The target must match the truncated second, both singer IDs and MIDs,
the two native names in order and the unique item from a fresh QQ lookup. Keep solo
precedence. Only complete measured lyrics qualify. They can replace a line-only
transcription independently. Replacing another complete measured result additionally
requires the same normalized words and aligned starts as in step 4.

The optional discovery budget is at most 4.3 seconds inside the existing request deadline.
Metadata expires after a day in the bounded process cache. Reload rereads it. Failed lookups
do not replace an available result. The private evidence on a selected recording binds
the Spotify request, provider IDs, supporting releases and catalog anchor and survives
JSONB key reordering. Reopening rechecks it. A bare provider ID hint cannot reconstruct
the evidence. Neither a manual correction nor repeated playback changes these rules.

Run `node --test tests/unit/catalog-artist.test.js tests/unit/qq-artist-identity.test.js`.
For evaluation, withhold whole artists from the reviewed registries and count unmatched
queries and failed provider reads. Count a singer link separately from an actual gain
in aligned words. Challenge candidates with covers, live versions and divergent clocks.

### Last search after a Spotify miss

On a v3 App Remote miss with one Latin-script performer and a Han title,
try the title and native name on QQ and NetEase, unless a duet is pending.
Prefer evidence for this recording. A worker also retains up to 256 spellings
from successful, revalidated bilingual recordings for six hours, keyed by
Spotify artist ID and observed name. The spelling guides discovery only.
A cold worker can still use the current recording's evidence.

The pass has three seconds at most inside the delivery deadline. Each
provider gets one page and at most one fresh item read. Require a unique
listing on the playback album and a tight clock, recheck performer IDs,
QQ MIDs, title, version, album, cover status where available and provider
sheet, and reconstruct identity evidence against the original request.
An abbreviated QQ listing for a less common soundtrack role must regain
the complete title in detail. For the exact bilingual catalog item,
a bare provider title can also agree through a matching QQ subtitle, or
through a single recognized drama or film role and a NetEase clock within
50 ms. The stored evidence binds the QQ song MID and subtitle for this
catalog check. Another album, a prior spelling alone, and a conflicting
provider ID cannot grant this permission. No existing answer is displaced.

Separately, on title-only suggestion recovery, a single matching native
performer from LRCLIB or NetEase can supply a query for the other provider.
Keep original labels. A full 20-result page can add one match in place of
a row that fails both name and duration checks. Skip conflicting pages,
pages without room and failed providers. QQ remains outside suggestion search. The
client still previews and compares both sheets before it can present an
untimed suggestion. No suggestion creates automatic recording evidence.
