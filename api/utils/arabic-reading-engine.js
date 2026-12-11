// The Arabic reading engine's identity, in a module with no imports so the
// pronunciation profiles can name it without loading the generator (which
// imports the Song Library store, which imports the profiles).
export const ARABIC_READING_RECIPE='ar-sung-3';
// The blind review (app evaluation/translation/ARABIC_READINGS_RESULTS.md) chose Astra at medium effort:
// Luna at every effort misread verb person and gender, which a reading line must get right.
export const ARABIC_READING_MODEL='gpt-6-astra';
export const ARABIC_READING_EFFORT='medium';
export const ARABIC_READING_ENGINE=`${ARABIC_READING_MODEL}-${ARABIC_READING_RECIPE}`;
