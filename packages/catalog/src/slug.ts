// Pure slug helpers shared by rig-api (server-side derivation) and rig-admin (live form sync).
// No imports: both the Worker and the browser bundle load this file directly.

/** Letters NFKD does not decompose into a base letter plus combining marks. */
const TRANSLITERATE: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

export const DEFAULT_SLUG_MAX = 120;

/**
 * "Baldur's Gate 3: Deluxe & Co." -> "baldurs-gate-3-deluxe-and-co".
 * Lowercase ASCII, accents stripped, "&" spelled out, apostrophes dropped, every other run of
 * non [a-z0-9] characters becomes one hyphen, and the result never starts or ends with one.
 * Returns "" when nothing usable is left (the caller treats that as "no slug yet").
 */
export function slugify(input: string, max: number = DEFAULT_SLUG_MAX): string {
  const folded = String(input ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[ßæœøłđðþı]/g, (ch) => TRANSLITERATE[ch] ?? ch)
    .replace(/&/g, " and ")
    .replace(/['’‘`]/g, "");
  const slug = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.slice(0, Math.max(0, max)).replace(/-+$/g, "");
}

/** `base` for n <= 1, otherwise `base-n`, with the base shortened so the whole slug fits `max`. */
export function slugCandidate(base: string, n: number, max: number = DEFAULT_SLUG_MAX): string {
  if (n <= 1) return base.slice(0, max).replace(/-+$/g, "");
  const suffix = `-${n}`;
  return `${base.slice(0, Math.max(1, max - suffix.length)).replace(/-+$/g, "")}${suffix}`;
}
