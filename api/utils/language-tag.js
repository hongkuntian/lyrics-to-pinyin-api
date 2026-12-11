// A lyric's source language as BCP 47 canonicalizes it, so the detector's ISO 639-3 tags compare
// with profile and policy tags: Standard Arabic `arb` is `ar`, while `ar-Latn` stays its own tag.
export function canonicalLanguageTag(value) {
  try {return Intl.getCanonicalLocales(value)[0]??'und';} catch {return 'und';}
}
