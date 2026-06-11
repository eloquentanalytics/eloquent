// Dedup prefilter helpers. See SPEC §4.1 ("normalize") and §4.2
// ("normalized-string prefilter").
//
// These are pure functions with no I/O. They are used both at
// candidate-insert time (to populate `candidates.normalized_key`) and
// at dedup-lookup time (to find confirmed items whose normalized keys
// share a substring of length >= 6 with the candidate).

const ENTITY_SUFFIXES = [
  "corporation",
  "company",
  "gmbh",
  "corp",
  "inc",
  "ltd",
  "llc",
  "plc",
  "co",
  "sa",
  "ag",
  "bv",
];

/**
 * Normalize a label for dedup. Lowercases, strips punctuation (keeps
 * alphanumerics and spaces), collapses whitespace, and removes common
 * entity suffixes from the tail. Deterministic.
 */
export function normalize(label: string): string {
  let s = label.toLowerCase();

  // Strip everything that is not an alphanumeric or whitespace.
  // Whitespace is normalized to a single space below.
  s = s.replace(/[^a-z0-9\s]+/g, " ");

  // Collapse runs of whitespace.
  s = s.replace(/\s+/g, " ").trim();

  // Repeatedly peel known entity suffixes from the tail. We loop so a
  // label like "Acme Corp Inc" collapses fully to "acme".
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of ENTITY_SUFFIXES) {
      const needle = ` ${suffix}`;
      if (s.endsWith(needle)) {
        s = s.slice(0, s.length - needle.length).trim();
        changed = true;
        break;
      }
      if (s === suffix) {
        s = "";
        changed = true;
        break;
      }
    }
  }

  return s;
}

/**
 * Returns true if `a` and `b` share any contiguous substring of length
 * >= `minLen`. Used by the dedup prefilter to surface near-matches in
 * addition to exact normalized-key matches.
 *
 * Lists in this service hold tens to low thousands of items and labels
 * are short, so the naive sliding-window O(|a| * |b|) check is fine.
 */
export function sharesSubstring(
  a: string,
  b: string,
  minLen: number = 6,
): boolean {
  if (minLen <= 0) return true;
  if (a.length < minLen || b.length < minLen) return false;

  // Slide every window of length `minLen` from `a` against `b`.
  // First hit wins; we do not need to find the longest match.
  for (let i = 0; i + minLen <= a.length; i++) {
    const window = a.slice(i, i + minLen);
    if (b.indexOf(window) !== -1) {
      return true;
    }
  }
  return false;
}
