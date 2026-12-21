/** Small text helpers used by the grounding checks and the rule-based marker. */

const STOPWORDS = new Set(
  (
    "a an the and or but if then than so of to in on at by for with from into onto as is are was were be been being " +
    "it its this that these those there their they them he she his her we our you your i me my do does did done " +
    "has have had not no yes can could will would shall should may might must also very just about which who whom " +
    "what when where why how all any each some such more most other own same too only up down out over under again"
  ).split(" ")
);

/** Lower case, straight quotes, no punctuation, single spaces. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\p{L}\p{N}'%.\s-]/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(text: string): string[] {
  const n = normalize(text);
  return n ? n.split(" ") : [];
}

/** Tokens without common words, with a light plural trim, for comparing meaning. */
export function contentTokens(text: string): string[] {
  return tokens(text)
    .filter((t) => !STOPWORDS.has(t) && t.length > 1)
    .map(stem);
}

/** A very light stemmer: enough to match "rates" with "rate" and "rising" with "rise". */
export function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 4 && word.endsWith("es") && /(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  return word;
}

/** Jaccard similarity of two texts' content words, 0 to 1. */
export function similarity(a: string, b: string): number {
  const sa = new Set(contentTokens(a));
  const sb = new Set(contentTokens(b));
  if (sa.size === 0 || sb.size === 0) return normalize(a) === normalize(b) ? 1 : 0;
  let both = 0;
  for (const t of sa) if (sb.has(t)) both += 1;
  return both / (sa.size + sb.size - both);
}

/**
 * How well `evidence` is backed by `source`, 0 to 1. A quote found word for
 * word scores 1; otherwise the share of the quote's content words that
 * appear in the source. The model is asked to copy its evidence, so a low
 * score means it made the quote up or took it from somewhere else.
 */
export function evidenceSupport(evidence: string, source: string): number {
  const e = normalize(evidence);
  if (!e) return 0;
  if (normalize(source).includes(e)) return 1;
  const words = contentTokens(evidence);
  if (words.length === 0) return 0;
  const have = new Set(contentTokens(source));
  return words.filter((w) => have.has(w)).length / words.length;
}

/** "12:30" or "1:02:03" to seconds; null when it is not a time. */
export function parseClock(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d{1,2}$/.test(p))) return null;
  return parts.map(Number).reduce((total, n) => total * 60 + n, 0);
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
