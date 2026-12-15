# Lyrics selection revision: 2026-09-08

The additive API 2.3.0 field `metadata.selection_revision` is `lyrics-selection-2026-09-08-durable`. It also participates in server cache keys and is checked on Redis reads. Old payloads are not stamped with the new revision. Lyrica only persists this revision; displaying an older server response during rollout does not renew its cache eligibility.

## Identity and discovery

Known soundtrack descriptions accept paired parentheses or square brackets,
including their full-width equivalents. For example, Apple catalog `1482174811`
labels 我和我的祖国 with `[电影《我和我的祖国》同名主题曲]`; the bracket style
must not prevent its same-ID 王菲 localization from discovering QQ `239333669`.
Only recognized informational descriptions are removed for matching/search.
Guest credits, rendition/version qualifiers, unknown annotations, nested or
unbalanced brackets remain material. Provider labels, lyrics and measured cues
are unchanged; artist, duration, version and ambiguity gates still apply.
The `soundtrack-brackets-1` acquisition capability invalidates old selection
caches without changing the public response contract or selection revision.

A soundtrack description may also name one work in 《》 or 「」 and a song role
from a closed list (守护曲, 恸情曲, 故事曲, 印象曲, 心动曲, 救赎曲, 情深曲,
陪伴曲, 推广曲, 宣传曲, 角色歌 and similar soundtrack roles in
`recording-title.js`), with an optional media word (电视剧, 电视连续剧, 电影,
动画电影, 网络电影, 影视剧, 网剧, 网络剧, 剧集, 动画, 游戏) before or after the
work and up to two qualifier words from a closed list: the role words
themselves and the mood words 燃心, 暖心, 走心, 深情, 热辣 and 欢乐
(`石楠小札 (《玉簟秋》电视剧燃心守护曲)`, `若你的世界没有暖阳
(《入青云》影视剧宿命救赎曲)`). A role outside the list, or any other wording
before the role (`重編故事曲`, `另錄故事曲`, a character's name), keeps the
bracket material. So does, for these song roles and for the theme roles alike, any
wording outside the quoted work's own name that names a rendition: an
instrument, instrumental, accompaniment, a cappella, arrangement (改编, 重编,
编曲), re-recording or another take (any 录 or 錄: 重录, 另录, 灌錄; a documentary,
纪录片 or 纪录电影, is not one; nor is a stage, radio or audio drama, 话剧, 音乐剧,
舞台剧, 舞剧, 童话剧, 有声剧, 声优剧, or a theatrical edition, 剧场版, a film, as in
`剧场版动画《甲》主题曲`; only the medium's name is set aside, so a rendition
after it still counts: `《甲》主题曲 音乐剧风格` names a style, `音乐剧版` a
version and `音乐剧选段` an excerpt; a style or manner (式, 风, 腔, 味, 范, 感)
after any medium the parser names, Han or Latin (影集, 连续剧, 歌剧, 广播剧,
`TV Special` and `Radio Drama` included, and a medium's own edition, `电影版风`), directly or after spacing or punctuation within the
same clause, is a rendition when it ends a word: the text written against it
is empty, or some reading of it splits it into description words in any order
(`原声音乐剧` as 原声 and 音乐剧), up to a role or to the next spacing,
punctuation or quoted work (a role position
such as 片头, 中文, soundtrack wording such as 原声, 原声带, 原声专辑 or 原声大碟
(and 专辑 or 大碟 on their own, as after `OST`), an episode or season, a medium or its edition,
影视 or 电视 (film and television, television: `影视主题曲`, `影视原声带`, `电视原声带`),
Latin letters or digits, and 的, 之 or の, ended by spacing, punctuation or any symbol, an emoji included; before a role, also the role
qualifiers and 同名, 原创 or 官方, though never directly after a particle). So `音乐剧式`, `音乐剧 风`, `音乐剧腔`, `《甲》电视剧风主题曲`,
`《甲》影集风片尾曲`, `《甲》电影·感主题曲`, `《甲》电视剧风的主题曲`,
`《甲》音乐剧式片头主题曲`, `《甲》电视剧风中文主题曲`, `《甲》电视剧风片头中文主题曲`,
`《甲》音乐剧式电影主题曲`, `《甲》电视剧风原声音乐剧主题曲`, `《甲》电影风故事第 1 话主题曲`,
`From "Alpha" Film 风OST`, `From the Film – 风 "Alpha"`, `《甲》主题曲 | the Film 风` and
`From "Alpha" TV Special 风` keep their brackets. A quoted work or a clause
separator between them breaks the reading, and any other Han text after the
style character starts a longer word, the name of a work (a qualifier
directly after a particle reads as a name, so `电视剧风的故事主题曲` names a
work), as does the text after a `from` phrase's Latin words up to its last
medium word (hyphenated with a hyphen, U+002D or U+2010 to U+2012, though not another dash
and not a hyphen that ends a word: `From the Anime—the Film 风` and `From the Film Alpha- Film 风`
keep their brackets) when no quoted work follows in its
clause, and after a later clause's `the` and medium within a `from` phrase
(`From the Series 风 & the Film 风`); those words never cross `and`, a clause
separator (`From the Film Alpha and Film 风` keeps its bracket, as with `&`), so `纪录片《甲》风光主题曲`, `From the Film "Alpha" 风`,
`From the Film 风`, `From the Musical Film 风`, `From the Made-for-TV Movie 风`, `音乐剧/风`, `From the TV Series 风起陇西`,
`动画 风之谷 主题曲`, `电影风中奇缘主题曲`, `电视剧风的故事主题曲`, `电影 | 感动插曲`
and the two-character words `风味` and `感觉` are descriptions, as before), a new interpretation or new lyrics (重新, 演绎, 填词, 改词),
speed or pitch, clip or excerpt (片段, 选段, 节选), a cast (卡司), language, dialect or a named foreign
script, voice, solo or duet, dance, mix, style (风格), release, or a Latin edition word or
abbreviation (`粤语主题曲`, `主题曲 钢琴版`, `泰语故事曲`, `泰文推广曲`,
`变速故事曲`, `竖琴守护曲`, `主题曲 DJ版`, `主题曲 卡拉OK`, `Piano Ver.`, `Inst.`,
`TV Size`, `Short`, `KTV`, `Off Vocal`). For the theme roles alone (主题曲,
片尾曲..., which were already informational), `中文` (the default language of a
Han title, as in 孤勇者's `动画剧集中文主题曲`), `原声` or `原声音乐` (`电影《Y》原声主题曲`), an
episode (`第1话片尾曲`) and the work's own edition (`影集版片尾曲`) are not
renditions; the listed song roles get no such exemption (`《甲》中文守护曲`
stays material). 文 and 乐 on their own are not renditions (`文旅推广曲`,
`欢乐成长曲`), and wording inside the work's name (`《何以笙箫默》`) never
counts. A Latin description (`From "Alpha"`, `Theme from Alpha`) is held to the
same Latin edition words outside its quoted works and its lead, written with
any dash or other punctuation between their parts or joined (`TV-Size`,
`TV–Size`, `Re–Recording`, `Lo–Fi`, `Re-Mix`; the same in a Han role
description), and to the Han rendition words above (`From "Alpha"
重新灌錄主題曲`, `From "Alpha" - 粤语版`); soundtrack wording (`Soundtrack`, `OST`,
`Score`, 原声, 原声音乐), an episode (`From "Alpha" 第2话`), a medium that shares an
edition word (`Radio Drama`, `TV Special`, `Short Film`) and the media above
(a documentary, 音乐剧, 剧场版) are not one, while a rendition after
any of them still is (`From the Short Film "Alpha" - Piano Version`, a cut as
in `From the Short Film "Alpha" – Director’s Cut`, an uncut or unedited
edition as in `From the Short Film "Alpha" - Uncut`, an excerpt as in `From
the Musical "Alpha" - Excerpt`, a cast recording as in `From the Musical
"Alpha" - Original Cast Recording`, a style; a quoted work's
own name is not one, so `From the Film "Uncut"` is a description), so `From "Alpha" - TV Size`
and `From the Series Alpha - English Version` keep the bracket material, where
`72b57db` read any `from` bracket as informational. A work is quoted in a paired 《》, 「」, 『』, `"…"` or `“…”`, with no quote
mark inside its name (`电影『甲“旧名”』片尾曲` is not recognized); each quoted
work in a role description must be followed by its own role in its own
clause (`《甲》主题曲|《乙》插曲`; `《乙》|电影主题曲` and `《乙》、《丙》主题曲` are
not recognized), and a description with any other quote mark outside
its works, paired or not (`电影《甲片尾曲`, `電影"甲片尾曲`, `"甲" 《乙》主题曲`),
is not recognized. A dash description and a listed song role read their work
with the same grammar and the same media words (`X - 动画电影《甲》主题曲`),
straight and curly double quotes included (`X -
电视剧"甲"主题曲`, `X ("甲"电视剧故事曲)`).
ASCII single quotes are not work quotes (`X (From 'Alpha')`, as before).
This applies on either side of a comparison: QQ's `X (《Y》粤语歌)` or `X
(《Y》粤语主题曲)` is not the request `X (《Y》电视剧主题曲)`. Of the user's 1,251
stored request and source titles and albums, none parses differently from the
previous rule set beyond the intended described titles (read-only production
query).

Descriptions are informational, but when both titles' descriptions (bracket or
dash) name works and they share none, the titles conflict, under every title
policy (Spotify, Apple, and the catalog-equivalence rules): `三寸天堂
(《另一部》电视剧片尾曲)` is not `三寸天堂 - 《步步驚心》電視劇片尾曲`, and an
Apple request `X (《甲》主题曲)` no longer matches QQ's `X (《乙》主题曲)`. A
work counts inside any of the paired quotes above (`電影"甲"片尾曲` is not
`電影"乙"片尾曲`, nor `电影『甲』主題歌` `电影『乙』主題歌`). Explicit media, a film
or a series (Han or Latin wording, read outside the quoted works; 影集, as in
`《甲》影集版片尾曲`, names a series), are compared
on each work both titles name: `X (《甲》电影主题曲)` is not `X (《甲》网剧主题曲)`,
and `X (《乙》电影主题曲)(《甲》电视剧故事曲)` is not `X (《甲》电影主题曲)`; a
medium on one side only, 影视剧 (neither), or a label naming both (`电影电视剧主题曲`)
does not conflict, and a medium given to one work never stands in for another
(`X (《甲》电影主题曲)` matches `X (《甲》主题曲|《乙》电视剧插曲)`). A work's
medium is read from its own part of the description, which starts after the
last role before it and ends with its own role; wording after that role that
names no role is still the work's, up to the next separator (`|`, `/`, `、`,
`;`, `,`, `&`, `and`), so `《甲》主题曲 - 电影` and, after the last work,
`《甲》主题曲|电影` describe 甲 as a film, and in `《甲》主题曲 -
电影|电视剧《乙》插曲` 乙 is a series. A role outside every work's
part is a description without a work: in `电影主题曲|电视剧《乙》插曲` 乙 is a
series, and in `《甲》电影故事曲|电视剧插曲` 甲 is still a film. A Latin work
has no role, so its part ends with the work, or with the description for the
last work, and wording after it up to the next separator (`and` included) is
its own too: `From the Film "Alpha" and the Television Series "Beta"` gives
Alpha the film and Beta the series, and so does `"Alpha" the Film and "Beta"
the Series`. The separators split a description into clauses before any role
is read, in every description form, never inside a work's name (`From the
Film "Pride and Prejudice"`): a clause with a role and no work names no work
(`From "Alpha" the Film | 电视剧插曲`: Alpha a film, the series role without a
work), and a clause with neither belongs to the clause before it, the last
work (`《甲》主题曲|电影|《乙》插曲`: 甲 a film) or, after a clause without a
work, none (`主题曲 - 电影|《乙》插曲`: 乙 has no medium); clauses before the
first work lead it (`电影|《甲》主题曲`), unless a role comes before that work in
its own clause or in a clause of its own, which they then lead without a work
(`电影|主题曲 《甲》插曲` and `电影|主题曲|《甲》插曲`: 甲 has no medium). In a description a whole-word Latin
`TV` is television (`From the TV Special "Alpha"` is a series, as `From the
Television Special "Alpha"` is; `KTV` is not), and a theatrical edition,
剧场版 or 劇場版, is a film, and so is a television film (`TV Movie`,
`Television Film`, `Made-for-TV Movie`, as 电视电影). When neither
title names a work, two descriptions that each name one medium conflict when
the media differ. A title that describes its work in one medium is also not a
source filed on that work's soundtrack album in the other medium, in either
direction: `Synthetic (《甲》电影故事曲)` is not QQ's `Synthetic` on `甲
电视剧原声带` (or `甲 Original Television Soundtrack`, `甲 Original Drama
Soundtrack`, `甲 电视连续剧原声带`). The album must be the work's name followed
only by a soundtrack label naming a medium, read as in a description: `甲
Original TV Soundtrack` is television, and `甲 剧场版原声带`, `甲 电视电影原声带`
and `甲 Original TV Movie Soundtrack` and `Alpha Made-for-TV Movie Soundtrack` are films; this refusal reads more label
wording than the soundtrack-single equivalence admits, and another work's
album (`甲乙 电视连续剧原声带`) is not refused here.
When an App Remote single has only the song name, QQ's fresh subtitle
can establish the work and medium for its soundtrack release under the
[artist identity checks](ARTIST_IDENTITY.md). This requires one linked
performer, identical titles and agreement to the whole second. The 界
regression uses this path with a joined Han and Latin singer name.

These media refusals are a new tightening for the theme roles under every
policy, Apple included: `72b57db` matched `X (电影《甲》主题曲)` with `X
(电视剧《甲》主题曲)`. They only refuse, and none of the stored titles parses
differently, but they also refuse one recording that two catalogs file under
different media (网络电影 and 网剧).

NetEase judges its rows with these descriptions (the shared Spotify title
gate), but chooses its second query as `72b57db` did: the titles read exactly
as `72b57db` read them (any bracket naming a theme role, with none of this
change's quoting or rendition rules, and no Spotify description match), and the
score read without the soundtrack-album medium refusal. A shallow row by
another singer that this change refuses as a re-recording (`因为爱情
(《甲》重錄電影主題曲)` for `因為愛情 (《甲》電影主題曲)`) therefore still keeps the
artist in the second query, as on `72b57db`. A shallow row
that matches only through a newly read description, a dash description or a
listed song role (`因為愛情 (《甲》电视剧故事曲)` against another singer's
`因为爱情`), therefore does not withhold the title-only page, and a shallow row
that only the medium refusal rejects (another singer's `因为爱情` on `甲
电视剧原声带` for `因為愛情 (《甲》電影主題曲)`) still keeps the artist in the
second query, as on `72b57db`; admission still refuses it. NetEase's three
performer-profile reads go first to rows plausible under `72b57db`'s titles,
and a winner among those rows stands, as it did there, before any row
plausible only through a newly read description takes a read or withholds it
as ambiguous (an exact dash-title row credited `Chan, Eason` above three other
singers' bare rows); such rows are read, and can withhold a winner, only when
`72b57db`'s rows name none. Selection keeps the same order: rows whose titles
match only once a description this change reads is set aside (`因为爱情` for
`因為愛情 (《甲》电视剧故事曲)`, judged against `72b57db`'s own title reading,
its dash grammar included) are ranked only after the rows `72b57db` matched have
had their say: their direct winner, their winner after their profile reads, or
their own lyric tie-break. That holds when only a newly matched row keeps the
page unresolved: `72b57db`'s rows are then told apart by their sheets as there
(two exact dash-title rows on the second page beside the singer's bare row:
every sheet is read and an exact row stands, where `72b57db` returned the bare
row). Each tie-break reads at most three sheets for the rows it ranks, over
both pages: sheets read for a newly matched tie on the first page do not spend
the reads `72b57db`'s rows had there (two exact rows on the second page are
still told apart by their sheets after the singer's two bare rows took two
reads on the first). So an exact row and a newly matched bare row by the
same artist on the same album no longer tie: the exact row is returned after
one search, as on `72b57db`. A newly matched row alone is still found, and a
row `72b57db` matched keeps `72b57db`'s editions (a newly matched row is not
one of its measured editions). `72b57db`'s own withholding (an unresolved
identity winner while one of its plausible rows is unread) is judged on its
rows alone: a newly matched row's identity evidence or direct credit neither
triggers it nor lifts it. Before a page's profile reads, only that test
withholds, so a newly matched row read on the first page does not stop the
second page's exact row from being read and returned. Wherever a winner is
returned, on any page, a row outside `72b57db`'s plausible rows (one only the
Spotify title gate admits, as a bare row for `72b57db`'s dash form `因为爱情 -
电视剧《甲》主题曲`) stands only once no plausible row with an unread performer
is left; a row `72b57db` found plausible stands as it did there, and where
such a row ties with one only the Spotify title gate admits while a plausible
row stays unread, the winner among `72b57db`'s plausible rows alone stands
(the dash form's exact row on the second page beside the singer's bare row).
For a catalog (Apple) request, a row's title is also compared as `72b57db`'s
catalog equivalence compared it, without a credited solo artist's prefix, so
`Eason Chan - Synthetic (《甲》电视剧故事曲)`, which `72b57db` matched there, is
one of its rows for `Synthetic (《甲》电视剧故事曲)`, and the newly matched
`Eason Chan - Synthetic` is not. A first-page winner that only a newly read
description matches waits for the second query, which `72b57db` made there
because nothing on the first page matched it. The deeper page then decides
over both pages' rows, as on `72b57db`: its winner stands (the exact dash-title
row, or a bare row on the requested album over the held one on another album),
and where it withholds (an identity winner while a plausible row's
performer is unread, or a tie with the same singer's equally ranked row whose
lyrics differ), the first page's winner is withheld too. The first
page's winner stands when that search fails, or when the deeper page names no
winner and withholds nothing. While a winner is held, the deeper search has
2.5 s, ending at the latest 250 ms before the provider deadline (Spotify's and
Apple's lookups, speculative discovery included, all set one); with less time
left the search does not start, and a search still running then is abandoned
as failed. Either way the held winner is returned instead of the request
timing out, and the caller's own cancellation still cancels. Its sheet is read
beside the deeper search (a lyric tie-break on the deeper page shares that
read, which is cancelled when another row or nothing is returned). The held row
comes back at once, with its sheet when that read has finished; otherwise the
read is handed to the caller, whose own sheet request adopts it under its own
deadline and cancellation as the one read it would have made: the sheet, its
explicit absence or the read's failure is the caller's, and only a read ended
before the caller came for it (a read nobody adopts ends at the provider
deadline, or 2.5 s after the search returns without one) is read again; a read
that has already failed keeps its failure, and a caller already cancelled gets
its cancellation. After a cutoff it comes back as it stands, without
the optional reads for a measured edition among its duplicates; otherwise
those reads wait for its sheet until 250 ms before the provider deadline, and
the row comes back as it stands when the sheet is not in hand by then. An
explicitly empty sheet (`nolyric`) is in hand, so an empty held row may yield to
a measured duplicate on its album, as any winner may. Those optional reads have at
most 1.5 s, ending at the latest 250 ms before the provider deadline, for every
NetEase winner.

A Spotify title of the form `Latin (Han)`, `Beautiful Myth (美麗的神話)`, is its
own title: no rule equates it with its Han wording alone, because the outer
wording is open vocabulary (`Beautiful Myth Uncut (美麗的神話)` names another
edition no word list can foresee), and the native catalogs carry no
translation to check it against. Providers search it by its own wording. The
reported recording is bound by review instead (Spotify reviewed sources,
below).

QQ checks a lyric sheet's own `[ar:]` and `[ti:]` headers against the fresh
song details. A duet's sheet may name only some of its performers
(`[ar:孙楠]` on 孙楠 & 韩红): the header splits only at credit separators into
whole performer names from QQ's structured singer list (catalog or display
name, never split), each naming a distinct performer; every way to read it (up
to 64 readings; a header with more is refused) must name the same set of
performers (a name two performers share, or a compound
name that also reads as two performers, is ambiguous, and a header that names
one performer twice, `[ar:Test & Test]`, is refused); QQ's structured singer
echo must still name all of them. A sheet header may carry the song's own
primary name (`[ti:一路生花]`) when the fresh details add only edition
annotations in the display title, each from a closed grammar judged before
normalization: Live (`Live`, `Live Version`, `Live版`, `现场版`), `Radio`,
`Single` or `Album` `Edit`/`Version`, a remaster with an optional year, `Mono`
or `Stereo` (`一路生花 (Live)`, `- 2011 Remaster`, same credits). `(出版风云)`,
`(Theme)`, `(OST)`, `(Bonus)` or any other annotation grants nothing; QQ's
structured song-name echo must still match the title.

For a Spotify legacy search result, the detail bundled with its first sheet
can establish this same primary header name. The detail must confirm both
song IDs, both album IDs, the full edition title, album name, duration,
ordered singer IDs, MIDs and names, explicit flag and ISRC. The Spotify
request must still match the release and pass recording admission. This
permission applies only to the sheet title. It grants no performer identity
or other label permissions. A detail mismatch gives no new permission.
For example, QQ lists 永不失联的爱 (Live) with the same episode as Spotify,
and its own lyric header uses the primary name 永不失联的爱.

QQ can time the opening parenthesis, comma and closing parenthesis of a
rights notice separately. After joining the tokens, accept ambiguous
parenthesis-and-comma text only if the entire row matches the shared
rights-notice rules. Keep the row in the source revision and apply the usual
credit and notice cleanup before measuring sung coverage. Unknown marker
syntax elsewhere still rejects the sheet. The `qrc-rights-notice-1`
selection capability retires earlier lookup results without changing the
revision of sheets that already parsed.

The `release-equivalence-2` selection capability (with the release-label
equivalence in ARTIST_IDENTITY.md) invalidates old selection caches; failed
lookups are not cached.

Title/annotation parsing is shared by search, legacy recording names and Spotify
recording names in `api/utils/recording-title.js`. The parser retains the raw
label, normalized label, search and recording projections, extracted guests,
recognized descriptions, applied rules and malformed-annotation status. Search
and recording projections remain distinct; the quoted dash-theme suffix is
enabled only where the existing admission policy permits it. Provider-owned
title evidence, structured contributor multiplicity and version/duration gates
remain separate from presentation parsing.

`explainRecordingMatch(candidate, request)` uses the same evaluation as
`recordingScore` and returns an internal versioned policy, acceptance, score,
first rejection reason and parsing/equivalence rules. Rules describe the
transformations considered; they are not recording or timing authority. A
`findRecording` rejection retains its existing public error reason and attaches
bounded `matchDiagnostics`: the total candidate count and at most eight source
IDs with their explanations. Existing lookup logs include this structure; raw
titles, artist labels and lyrics are not included. Ambiguity diagnostics sample
the actual tied candidates rather than unrelated rejected results. Both lookup
paths carry request IDs; the default console serializes complete JSON so nested
candidate explanations do not collapse to `[Object]`. The public API, scores and
selection/cache policy revisions are unchanged by this refactor.

Run the explicit local parity check:

```sh
node scripts/check-recording-match-parity.mjs --baseline <40-character-SHA> --out <report.json>
```

It compares the baseline matcher's existing exports with the current matcher
over deterministic presentation, material-change, threshold,
credit and ambiguity cases. This explicit local check reads the baseline matcher
from Git and uses the current unchanged dependencies; the hermetic test suite
does not depend on Git history. It compares results, scores, selected candidate
data and existing error codes/reasons, not the newly added diagnostics.

NetEase tries 30 results, then a bounded 100-result fallback when no usable verified recording was found. Up to three tied candidates can hydrate their lyrics for comparison. LRCLIB tries its exact metadata lookup, then script-aware searches and a distinctive movement suffix when applicable. Both providers still validate the complete returned recording.

Metadata equivalence requires a numeric catalog ID, the same nonempty normalized album, and duration within 0.5 seconds. It handles a reversed two-word solo artist name, an explicitly known artist prefixed to a title, a single ASCII-letter typo in a long Latin title (preserving all other diacritics and numbers), or a narrow Chinese stage-name form. It does not discard featured performers or recording versions. Responses preserve the provider's original labels and carry a proof bound to the original request.

LRCLIB's spaced `Singer + Guest` delimiter can normalize to `Singer & Guest` only when the complete title and requested contributor set already match after that formatting change. Existing complete stage names and unspaced plus signs stay intact. This adapter does not change Spotify's structured credit matching, duration limits, version checks, or ambiguity rejection. For mixed catalog labels such as a Chinese title with English artist names, discovery tries a complete, server-verified localization with that title before the canonical international query; the same catalog, album, duration, contributor and query-budget checks still apply.

Spotify's independent provider path can resolve contributor names through NetEase's artist-ID profiles. Every requested complete credit must map to exactly one profile name or alias, preserving multiplicity and all recording/version/duration checks. Provider display labels remain unchanged. If NetEase has ambiguous lyric timelines, one bounded native-name retry lets another independent provider validate its own complete recording and supply its own lyrics/timing. Only verified contributor-name equivalence is shared; Apple catalog aliases, lyric text and timestamps are not transferred. The original Spotify request hash, independent source context and response binding remain separate.

Incomplete App Remote credits use the same subset rule during NetEase profile
alias resolution as during recording admission: each observed whole name must
map to exactly one independently identified performer. Additional structured
provider contributors remain present; a complete catalog request still requires
all credits. Ambiguous profile aliases abstain. This fixes native duet lookups
whose observed English primary name differs from the provider's native spelling.

For Spotify album ranking only, a terminal `新歌+YYYY~YYYY精選` compilation caption
(including simplified script, full-width plus, dash ranges and `精選輯`) can match
the other album's complete base label. The years must be ordered. Exact album
labels rank higher; unrelated albums, different printed ranges and unknown
suffixes remain distinct. Original title/album version evidence and all artist,
duration, ISRC and sheet-ambiguity checks run unchanged. No words or timestamps
are merged between sources. The reported `6h9km3YJWVABKCV6SVF9LS` duet now selects
NetEase `116513` from *Men's Talk About Love*, rather than tying it with `114604`
from *关于你的歌*. Both native and catalog paths are in the maintained measured
discovery/source-positive cohorts; hermetic regressions also cover durable
save/reopen. Acquisition cache capabilities change; saved source identities and
already accepted document snapshots are preserved.

Duplicated lyrics can normalize script, punctuation and production credits only when all remaining line timestamps agree exactly. Conflicting timelines remain ambiguous. A response containing timestamps proves structural timing availability, not acoustic alignment.

Spotify uses complete credited artist names and its own request-bound identity.
Explicit track-version labels, album annotations/suffixes and recognized phrases
such as “Live at” remain version evidence. Ordinary album prose such as “Live
Through Tomorrow” or “Cover Me” does not classify a recording as live or a cover.
Equal ISRC never overrides a real version conflict.

`api/data/rejected-lyrics.json` also supports exact Spotify `itemIDs` with reviewed
negative source-language/text evidence. The current Japanese アイドル item is
separate from its English release; localized title spelling does not change its
language guard. Unknown items do not inherit it by title, artist or script. The
same predicate checks provider and durable caches, model/review/retry input and
Live Lyrics rendering. It supplies no replacement words, Apple aliases or timing.

## Usable lyrics and instrumentals

For a title containing non-Latin script, a usable recording-compatible source
containing that script outranks an exclusively Latin-script transcript, even if
the latter has line or measured word timing. Han and Japanese script are
compatible for this comparison. This is a conservative script heuristic, not
proof of language or transliteration: Latin titles, bilingual lyrics and
unrelated scripts retain the ordinary selection rules. Existing performer,
version, duration and ambiguity checks run before this preference; titles are
not freely shortened to admit a different recording. A narrowly quoted Chinese
TV/film theme description after a dash can resolve through Apple catalog proof,
matching album and duration within 0.5 seconds. Spotify treats only that same
anchored description as presentation metadata while preserving its structured
credits, version and duration checks. The description names one quoted work, a
medium (drama, film, web series, animation or game) on either side of it, `-
電視劇《X》片尾曲` or Spotify's `- 《X》電視劇片尾曲`, and an explicit theme role
(主题曲, 片尾曲, 片头曲, 插曲, 主题歌, including 片头 and 片尾 before 主题曲 or
主题歌). As with a bracketed description, its work and medium still count
for conflicting works, media and the soundtrack album rules in
[ARTIST_IDENTITY.md](ARTIST_IDENTITY.md). QQ's edition check for Spotify
requests treats both forms alike. Arbitrary dash subtitles, a dash
description without a medium or role, an instrumental and anything after the
description are not removed. Reported case: Spotify `2b3xiEbYupj2QpQPNP9o1R`
(Ivyan, `三寸天堂 - 《步步驚心》電視劇片尾曲`), whose exact LRCLIB sheet `8102142`
is a toneless pinyin transcript; the Han sheet `26135191` of the same release
(`三寸天堂 (《步步惊心》电视剧片尾曲)`, Ivyan, 无·果, 288 s) now matches and wins
by script (`tests/integration/spotify-dash-theme-description.test.js`).

Douyin's trending-song label `抖音热歌` (or `抖音熱歌`), already a description in
a bracket, is the same description after a spaced dash that closes the title:
`可不可以 - 抖音热歌` (also `–`, `—`). It is set aside for search and matching
under every policy, like the bracket form, QQ's edition check included, and
QQ's Smartbox query (which otherwise keeps the raw title) leaves it out:
Smartbox lists nothing for `可不可以 - 抖音热歌 张紫豪`. Only the whole label
counts: anything after it (`- 抖音热歌 Remix`, `- 抖音热歌 (Live)`,
`- 抖音热歌版`), an unspaced dash (`可不可以-抖音热歌`, the shape of an
artist-prefixed row) or a partial label keeps the dash text part of the title,
and anything before it (`可不可以 (Live) - 抖音热歌`) stays material. As with
the bracket form, a title with an unbalanced bracket keeps it, and the label is
never the whole title. NetEase's routing reads titles
as `72b57db` did, without this form, so a row matched through it is a newly
matched row there. Reported case: Spotify `2WBVjfhKzYXc6fhdpT0TtC` (张紫豪,
240.9 s). Every provider searched `可不可以 - 抖音热歌` and compared rows
against it, so NetEase found only another singer's remix, LRCLIB's `可不可以`
rows were title conflicts, and with QQ's legacy search failing the lookup
answered HTTP 502. Now Kugou `508653848` (KRC, fully word-timed) and NetEase
`553755659` (the recording Apple's `可不可以 (抖音热歌)` already bound) both
match. No stored request or document title used the dash form (read-only
production query, 2026-12-12).

For Japanese parenthetical work names, `全話OP` is a description of that same
work's opening theme. Matching retains the entire work name and all performer,
version and duration checks; it does not equate a bare title, another anime,
numbered OP, ED or TV-size label. After an admitted romanized exact match,
LRCLIB gets one additional artist-and-base-title search within its existing
deadline. This recovers reported Spotify `7dIi9GxNOaCJ75ZDLIQo70` (Sho Oosawa,
257.950 seconds): exact LRCLIB `10923290` has romanized plain text, while
`9684459` has Japanese text and provider line timestamps under the same work's
`全話OP` label. This is metadata/source validation, not acoustic verification.

Latin-only candidates remain last-resort fallbacks. They leave a fixed bounded
discovery window, do not flash as progressive readable results, and are returned
at completion if no better usable source is found. LRCLIB continues its existing
bounded searches after an exact timed fallback; outages or rate limits preserve
an already admitted positive. Explicit source previews remain available.

The acquisition capability includes `native-script-2`, invalidating old server
selection caches without changing the response contract or selection revision.
Latin-only fallbacks expire after five minutes, including timed ones. Existing
saved/native documents are not rewritten; Reload lyrics requests fresh selection.

Provider-declared language is optional evidence, not a recording or timing
criterion. Within the script preference above, complete measured timing keeps its existing priority even when a
language declaration is absent, broad or contradictory. At the response-size
limit, optional language diagnostics give way before measured cues. See
[PROVIDER_LANGUAGE_EVIDENCE.md](PROVIDER_LANGUAGE_EVIDENCE.md).

Explicit production-credit lines and instrumental placeholder prose are excluded from vocal lyrics. Invalid or out-of-duration timestamps become untimed text. A credit-only synced field can fall back to a usable plain transcription. Only an explicit provider instrumental flag (including NetEase's fixed full “纯音乐，请欣赏” marker) with no vocal text yields `quality.instrumental: true`, `quality.synced: false`, and `lines: []`. Do not count these as lyric coverage.

When Apple reports lyrics for the exact catalog ID without conflicting
storefront evidence, an instrumental-only provider match leaves time to
check other verified catalog spellings within the existing deadline. A
provider's instrumental flag can supply a zero-line result for the current
automatic request. Automatic lookup does not cache that response or reuse
an earlier instrumental response. Catalog evidence of no available lyrics
can still be reused, and the verified request spelling takes precedence
when that evidence is negative or conflicting. Otherwise, an instrumental
result makes the catalog context refresh on the next request. Fresh catalog
resolution bypasses the Apple adapter's song cache, and a warm backend
checks shared catalog context after a lyric-cache miss. Final instrumental
responses omit lyric structure.

## Recording-bound timing correction

Apple catalog 966805806, Faye Wong / 王菲, 匆匆那年, 241 seconds has a reviewed source correction. The rejected 30-line timestamp fingerprint was confirmed in the reported phone cache. It is late against multiple alternative source tracks; this is not an application clock-offset repair. LRCLIB 38130197 supplies a replacement timeline, guarded by a content/timing hash and the recording metadata. The correction has its own bounded fetch budget inside the provider deadline. If the source changes or cannot be fetched, known-bad timing becomes readable untimed text while another provider can still win. This temporary degraded response omits cache eligibility revision and is not stored in server or native caches, so a later request can retry the replacement.

Every replacement row must normalize to the corresponding original row to preserve the exact original spelling and character ranges. Otherwise the complete verified replacement transcription is used, and clients must not blindly migrate edits. `metadata.timing_correction.source_fingerprint` identifies the upstream replacement track, not the final text-preserving payload. A catalog-bound Chinese localization uses catalog alias proof; reversed English name formatting uses metadata equivalence proof.

Independent provider agreement is evidence for this correction, not proof from listening. The opening replacement timestamp is 28.32 seconds; the user confirmed the corrected timing against Apple Music on 2026-09-08.

## Regression evidence

Hermetic tests cover retries, bounded discovery, recording/version/guest rejection, explicit instrumentals, credit-only fallback, stale server caches, request-bound proofs, correction fingerprints and fallback deadlines. An independent matrix contains 11 valid controls and 108 wrong performer, guest, version, title or duration variants; all pass. Full-library coverage must be measured through the native client as well, because authenticated MusicKit localization is unavailable to a direct backend-only audit.

## Durable recovery and freshness

Automatic lookup includes a bounded Kugou fallback with exact full title/credits, one-second duration tolerance and recording-version checks including versions present only in the requested album. Only official recommended lyric candidates are eligible; tied candidates must agree. A leading `title - artist` heading is removed when its title matches the song's with the formal label `(正式版)` set aside on both sides. Transport credentials never enter the public response or caches.

Reviewed cross-catalog discoveries are metadata-only registry entries. Every request revalidates its complete accepted Apple catalog signature and the exact NetEase recording ID, album ID/name, paired contributor IDs/names, duration, and noncontradictory lyric headers. Changed sources fail closed. This recovers the Tomorrow Will Be Better ensemble and Eason Chan Arcane recording without broadening ordinary performer matching.

For Apple Music 愛如潮水, the owner confirmed the words and timing from NetEase
`28819834` against the exact `893291710` compilation playback. NetEase's
ordinary metadata search ties with two other provider albums, whose sheets
disagree. The reviewed word-timing entry checks the full Apple request and a
fresh exact catalog anchor, then reads current NetEase album and performer IDs
and the sheet's own YRC. It requires the reviewed parser revision and complete
measured coverage. The lookup uses at most 1.5 seconds inside the existing
NetEase slot. Ordinary providers can still supply a readable fallback.

The reviewed response uses an exact request cache key and never seeds a
provider hint or canonical recording head. Library refresh advances that
request's own pointer. It preserves other requests that used the previous
document and retains an already verified timed document when the refreshed
provider result has weaker timing. The existing line-only refresh lifetime
allows an older accepted fallback to upgrade, and the live coverage workflow
requires the exact NetEase source for this catalog item. A manual choice
retains its existing precedence on the device.

LRCLIB may return plain text before a timed duplicate. A plain artist search
with album and duration evidence stays available while the existing title
variants run. When Spotify can try a localized credit using artist IDs or ISRC,
try that credit and all measured providers first. If only plain text remains,
use the remaining request budget for title variants even if a cached hint or
another provider won the tie. Check the same pages against both admitted
credits, starting with the localized name. Promotion
requires an admitted recording, the same normalized release, matching lyrics
and a complete, ordered timeline within both clocks. Durations must agree
within 0.5 s. Spotify can also use the ordinary three-second recording gate
when both releases match the requested album and the normalized lyrics
are identical. Exact ties discard a plain duplicate
only for identical words and duration. Competing timelines remain ambiguous.

Keep readable text available while searching. A failed preview or the last
word provider returning empty must leave an outstanding line provider its
remaining upgrade window. For equally suitable native, complete results,
prefer measured words, then synchronized lines, then readable text. Preserve
listener reviews, manual choices and the request deadline. An unverified
suggestion always stays text-only, even if the provider supplied timestamps.

In manual search, a complete timeline within both durations outweighs small
duration differences on the same named recording, version and release.
Known timing outranks unknown timing in that group. Inspect a unique matching
QQ listing for measured timing before ranking LRCLIB lines first. Within the
ordinary duration window or on a longer release, a line sheet under the
listener's credit can corroborate a fresh QQ preview. Require the same title, album
and version, at least eight timed rows and durations within two seconds of
QQ. A different provider credit needs a second sheet under that credit.
The entire normalized text and every line start must match a QQ segment
boundary within 500 ms, in order, even across different line breaks.
This changes the picker order only. It grants no playback authority.

For a Spotify search with the prefilled song and artist, the manual picker
queries QQ and NetEase with the base search title so a soundtrack caption
doesn't bury the recording. A unique, longer LRCLIB line sheet with matching
names, album and version can guide comparison when its line times fit
playback and no names match within three seconds. Each provider gets at
most one unambiguous preview within the original search deadline. Require
the same version, duration within 0.5 s of the reference, and the original
performer or a common native name verified through a single NetEase artist
profile. A preview compared this way moves up only if every cue fits
playback and all sung rows (at least eight) agree in text, order and start
within 0.5 s.

Even with competing line sheets, a QQ listing already reviewed for this
Spotify item, observed duration, album and credit can lead the picker.
Require the matching search listing, a fresh preview matching the reviewed
detail and word timing on every row that fits playback. The picker lacks
Spotify artist IDs and cannot establish recording identity. Both ranking
rules preserve the source labels, duration warning and listener's timing
choice. Edited queries and automatic text recovery skip these previews.

Spotify has a separate metadata-only registry in
`api/data/spotify-reviewed-sources.json`. A recovery requires the exact Spotify
track ID, the entry's credit as observed (a complete credit with its ordered
contributor names, or App Remote's incomplete credit), title, album and
near-identical duration, plus fresh independent source ID, album ID, paired
performer IDs/names and recording metadata from NetEase or QQ; for QQ also the
reviewed display title and subtitle as QQ's detail returns them (a blank or
missing display title is another listing), which name the work and its
medium. Artist IDs the request carries must be the reviewed ones; a request
may leave them out unless the entry sets `requiresArtistIDs` (song 2's complete
credit at QQ), so the NetEase entry binds a complete credit without IDs as on
`72b57db`. Each entry names one
provider, and a request reaches each provider's entry on its own. A reviewed
request reads its source by ID (NetEase `/song/detail`, QQ's
`get_song_detail_yqq` on `u.y.qq.com`, not QQ's legacy search host) and
searches nothing else at that provider; a source that no longer matches its
review fails there. Versions, ISRC and explicit
conflicts still reject. The source's duration stays within 0.5 s of the
reviewed listing and, by default, of the request; an entry may name a
`durationAllowance` (above 0.5 s, at most the ordinary 3 s Spotify gate) for a
reviewed pressing of the same performance that runs a little shorter or
longer, and any other value fails closed to 0.5 s. This is no permission to equate arbitrary ensembles
with Various Artists, and no Apple admission, transcription or timing is copied.
The bound evidence and provider album ID survive cache and durable-document
validation; source hints still fetch and revalidate their current source.

A reviewed `shortClock` entry is a separate exception for a specific Spotify
App Remote observation. The exact shorter clock in milliseconds, artist ID,
album, title and track ID must match. Require the reviewed QQ ID, credits
and duration. Fresh and retained responses must have the reviewed QRC
revision, row and segment counts and all measured rows must fit playback.

QQ must agree with the Spotify catalog length within 0.5 s unless the
review also pins a catalog-length LRCLIB sheet. This second route applies
only when QQ is more than 0.5 s shorter than the catalog. For 起風了 the
phone reported 282.038 s, QQ listed 311 s and Spotify listed 323.795 s.
The review compared all 482 normalized sung characters in order against
LRCLIB 8562204, after removing QQ's opening title and artist credit.
For each reference line, store its first matching zero-based QRC segment
and the independent start in milliseconds. On acquisition and reopen,
check every pair within 500 ms, in order, with at least eight anchors
spanning the first and last quarters of the cues. Keep QQ's own timing.

Never stretch cues, infer this exception from a duration gap alone, or
substitute the longer catalog request. This covers 神話．情話, 東風破,
刚刚好, 醒不来的梦, 画心Ⅱ, 起風了, 剛好遇見你 and 如果这就是爱情. 我們不一樣 uses the ordinary reviewed allowance
for its localized artist credit. See the exact requests and replay results
in `docs/research/reported-song-corpus.json`.

Spotify `5bcbAT32LJS87hklgOxUqM` uses NetEase `5276925`, whose original ensemble
is credited to 群星. The provider's own fresh YRC supplies measured cues.
Spotify `1pzWTdNiR4m93WR3YaGhnB` (`Beautiful Myth (美麗的神話)`, 孫楠 and 韓紅,
`Myth (神話)`, 292 s) uses QQ `97162` (美丽的神话, `《神话》电影主题曲`, 孙楠 &
韩红, 忘不了你, album `8170`, 292 s), the 2005 film theme. It has two entries:
the complete credit (Custom mode) and Default mode's App Remote request, which
observes only 孫楠. QQ's own QRC supplies measured cues. NetEase's 孙楠 & 韩红
row `238780` (恋曲神话) runs 299 s and is another recording
(`tests/integration/spotify-reviewed-qq-source.test.js`).
Spotify `1ook7sIUeq8RPk7BYNlukK` (`一剪梅 - 重制版`, Fei Yu-ching, `长江水`,
221.412 s, released 2026-03-01) uses QQ `724608106` (一剪梅 (重制版), 费玉清,
`长江水 (台版)`, album `102280327`, 220 s), the same remaster released the same
day, with a 1.5 s allowance: QQ lists whole seconds, and this edition runs
about half a second shorter (NetEase lists it at 220.898 s). QQ's word-timed sheet places the first line, the first
chorus and the last line at 27.2, 82.2 and 190.9 s, where the owner heard them
on the 221.412-second Apple copy on 2026-09-29 (28, 82 and 191 s). Wikidata
names no QQ singer for Fei Yu-ching, so no identity rule binds the English
credit, and NetEase's rows for both editions carry only the lyricist and
composer. Two entries again cover Custom and Default mode
(`tests/integration/spotify-reviewed-qq-remaster.test.js`).

**Reviewed timing defaults for Spotify.** On 2026-12-14 the owner chose QQ
Music `104838718` for Hebe Tien’s 小幸運 (Spotify `1ZeVIrCWzEmsJexkrgvjFv`),
2.8 seconds later. LRCLIB `8342575` had 44 line starts. The QQ soundtrack
listing credits 田馥甄 and has 41 sung rows with 417 cues. The first line
moves from 12.787 to 15.587 s and the chorus from 83.423 to 86.223 s.
This correction belongs to that Spotify release. Apple and manual sources
keep their own clocks.

App Remote reported this track at 265,521 and 265,522 ms. Spotify can
supply the artist ID independently of that one-millisecond difference.
The 265,522 ms request with the ID still returned LRCLIB on reload until
it was reviewed. Cover both durations with and without the ID, retaining
each exact request binding. A different artist ID still fails the review.
Check these combinations on future App Remote defaults before rollout.

To approve another QQ default, review the independent listing against the
recording in `api/data/spotify-reviewed-sources.json`. Include the evidence,
date, reason and exact request. Use `additionalMetadata` only for verified
observations of that same item. Pin `timingDefault.revision` to the original
QRC digest and set `offsetMS` to a nonzero integer within ±30,000 milliseconds (positive
means later). This records a decision. It collects no listener data or votes.

For QQ-capable clients the server checks this listing first. A changed QRC,
failed match or unsafe shifted timeline cannot receive the correction. Other
providers remain available. The server moves the cleaned rows, ends and
nested cues once, preserving the source digest and raw structure. The public
`metadata.timing_correction` records `basis: reviewed_offset`, review ID,
`source_fingerprint`, `offset_ms` and replacement status. The Spotify timing
revision covers the delivered timeline. Existing uncorrected automatic
responses are retried, and a verified stored result survives a provider outage.
Change the decision in the registry and use `diagnose-song.mjs --refresh`
after deployment for each affected request. Check the report, the stored
edition and an ordinary reopen. Keep a redacted corpus case and exercise the
exact timing in `tests/integration/spotify-timing-default.test.js`.

Both reported Spotify recordings (`6dMFbxf7TdjTy4KxnZJl7w` and
`5bcbAT32LJS87hklgOxUqM`) are retained in the hermetic acquisition/save/reopen
tests and both maintained live discovery cohorts. The duet also exercises slow
metadata followed by a valid timed download, with a competing plain source.
The daily live workflow separately requires 100% measured coverage for these
two reports, so the broader cohort's 99% threshold cannot hide either miss.
These checks establish source admission and structural cue coverage, not
acoustic alignment or physical-device adoption.

A separately reviewed official description can provide partial untimed words when no complete source is available. Exact catalog, official channel/video identity and paragraph hash must still validate live. `quality.partial` labels this state; clients must disclose missing repeats/timing and exclude it from complete lyric counts. Complete plain or timed words supersede partial words; instrumental candidates cannot erase verified vocals.

An unusually early final vocal cue opens bounded completeness discovery; it does not prove that a song is incomplete. Discovery requires a known duration, at least 80% timed vocal rows, at least 60 normalized text characters, a final cue before 60% of the recording and at least 45 seconds remaining. Instrumental tails and genuinely short vocals therefore remain readable when no corroborating source exists.

A fuller source corroborates an excerpt only after both sources independently validate against the same acquisition's recording metadata, including duration within three seconds. Localized targets share an internal acquisition identity only after catalog admission; arbitrary similar display names do not establish that relationship. The fuller transcription must have at least 1.5 times the normalized text and 80 additional characters, and contain at least 90% of the excerpt's characters in row order, consuming repeated occurrences. A fuller plain transcription can then beat a timed excerpt, including an excerpt with measured word timing. Rewrapping, punctuation changes, unrelated lyrics and incompatible recordings cannot establish completeness. The source objects are not mutated, and existing durable source/document/learning identities are not migrated.

Discovery aliases are separate from completeness evidence. When current Apple territories omit a native title, a reviewed label-backed search alias requires the complete accepted request signature and a matching live catalog anchor: catalog ID, artist, title, album and duration within 0.5 seconds. For an already identified catalog ID, a whole-second playback duration also admits the catalog duration within that same second (215 accepts 215.707, not 216). This accounts for truncated playback metadata without changing the accepted request duration or broadening fractional-duration, unknown-ID discovery or cross-ID equivalence checks. The reviewed Blue Bird compilation entry uses Apple's disc/track metadata and Sony's matching official track listing to search for `ブルーバード` within the existing bounded query count. This does not claim a live Apple storefront equivalent or grant timing authority; `catalog_items` contains only actual fetched catalog records. Changed or unavailable anchors disable the reviewed alias, and provider recording admission still runs independently.

LRCLIB checks fuller plain text alongside an abbreviated synced field and continues its existing bounded search for suspicious exact matches. Cross-provider discovery uses at most two concurrent lookups and a fixed, nonrenewing completeness window within the existing request/provider deadlines. Suspicious progressive snapshots wait for that decision; exhaustion, timeout or upstream failure retains the original readable fallback without falsely marking it partial. Known timing quarantines remain in force even when their untimed text supplies the fuller transcription.

Plain, partial and unresolved early-cutoff results expire after five minutes in server response caches; ordinary full timed and cacheable instrumental results retain the normal one-day lifetime. Reading Redis or disk preserves the original remaining freshness. Optional catalog localizations can upgrade plain lyrics within the existing bounded lookup; unavailable upgrades preserve readable words. The `corroborated-completeness-1` capability invalidates response, canonical and verified-context selection caches without changing API response version `2.5.0`, selection revision `lyrics-selection-2026-09-30-storefront-1`, or the public response shape.

Automatic durable-library heads use this same freshness policy. The playback request duration decides the early-cutoff check, even when the source response omits a duration. Measured timing is still judged against the provider's own duration and its stated precision, as at admission: QQ's whole-second duration admits a 248.5 s cue for a 248.204 s Spotify playback, and a NetEase cue after a shorter playback length but inside NetEase's recording stays valid. Substituting the playback duration there gave 254 complete QQ heads and 11 NetEase heads a five-minute lifetime instead of a day (read-only replay of 1,055 current pointers, 2026-12-10). A stale early-cutoff positive rechecks with `refresh:true`; an upstream outage retains the readable stored edition. The whole-document retention comparison also applies corroborated completeness before protecting timing: a verified fuller untimed edition can replace a timed excerpt, and a subsequent timed excerpt cannot regress the fuller head. Apple comparisons require matching server-bound request keys; localized source names additionally need the same validated canonical recording. Spotify comparisons retain the admitted candidate evidence stored with the source. Refresh creates or selects an immutable edition rather than rewriting the old source, its hash or existing learning/translation records. Exact-text timing-donor attachments remain separate and cannot append missing verses.

## Empty duplicate recovery

NetEase metadata ranking can prefer an empty duplicate by a few milliseconds.
After an unambiguous recording match, an empty or credit-only lyric sheet may
recover complete measured lyrics from the same normalized catalog album. Each
companion must independently pass recording admission, retain the exact full
performer ID set and version, and be within 0.5 seconds of both request and
anchor. Explicit instrumentals and partial transcriptions retain their existing
policy. A readable anchor still requires matching complete normalized text;
without an anchor transcription, cross-album recovery is disallowed.

The existing three-companion, 1.5-second sub-budget and caller deadline remain
unchanged. Adopt a complete source edition, including its own words, cues and
provenance; never graft timing onto another sheet. The internal acquisition cache
capability is `measured-releases-2`; accepted source hashes remain unchanged.
Apple catalog `1455596862` is covered by hermetic Apple/Spotify handler regressions
and both maintained live discovery cohorts. The source-positive cohort is checked
by the existing daily measured-timing coverage workflow, with a separate 100%
requirement for this regression so the aggregate threshold cannot hide its miss.
Live coverage measures
admission and cue coverage, not audible alignment or phone adoption.

## LRCLIB sheets that extend beyond the recording

Automatic acquisition checks LRCLIB's original performed cues when both the
source and requested playback durations are known. Two distinct cues more
than three seconds beyond both durations make the sheet's timing unusable.
The check uses the validated occurrence map, so credits and labels without
sung words cannot trigger it. Reviewed timing replacements keep their existing
precedence. A source with rejected timing can still supply readable words,
and the existing hedge can select another independently admitted provider's
timed edition.

Fresh responses, revalidated provider hints, response caches and automatic
library heads use the same evidence. An untimed fallback can replace a
rejected Apple canonical head while that pointer still references the exact
rejected document. Existing saved editions retain their original content.

The 5:33 release of Седая ночь (Apple 1723398483 and Spotify
5gYdQ3w6gpLGeHmvNsMH5A) reproduced the failure. LRCLIB 11830647 listed three
cues at 337.86, 345.87 and 354.12 seconds and shared its sheet with the
6:58 release. Returning 27 of 30 line cues had previously kept the wrong
timeline ahead of NetEase 2112702295. NetEase supplies 33 timed lines for the
5:33 recording, with no measured word cues. The maintained Spotify line
timing cohort checks that this recording returns a synchronization-eligible
binding.

### Spotify source capability 3

An ordinary strict NetEase recording receives a second word-timing opportunity when its own lyrics have line cues. Capability 3 is explicit on both the raw options and the Spotify library lyrics action. The optional search shares the existing sibling read budget. A candidate 3–8 seconds away must have matching performer IDs, compatible release metadata, identical ordered texts, complete measured word coverage and starts within 400 ms on every row. The actual donor timeline must fit the target clock. All eligible reads must finish and all qualifying timelines must agree. The selected provider song and original donor provenance are retained independently. The client and backend verify the primary anchors and emitted timeline. Verification lasts at most 24 hours. Earlier capability levels keep the ordinary recording policy.

A Spotify artist label may place two scripts directly next to each other. The bilingual profile rule checks the sole NetEase performer's raw, ID-verified canonical name and aliases against both spans of the observed Spotify credit. It requires an exact title and album, compatible versions, duration within 500 ms and one unambiguous performer. The evidence belongs to that recording, exact Spotify request and source. Cross-provider search continues to require its own artist evidence.
