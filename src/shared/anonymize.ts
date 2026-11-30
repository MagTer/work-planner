// Deterministic person-name anonymizer (work-planner:WORK-PLANNER-R6.2, work-planner:WORK-PLANNER-D2).
//
// Real names are replaced by synthetic ones assigned in order of first appearance, never by a
// hash of the name: a hash of a real name maps the same person to the same synthetic name in
// every upload, which lets anyone holding a list of candidate names link them back. Order
// keeps the output stable for the same workbook and carries nothing derived from the name.
//
// Everything else — teams, roles, countries, absence shapes, rotations — passes through
// untouched, so every collision the engine finds survives anonymization.

const FIRST_NAMES = [
  'Alma', 'Bertil', 'Cecilia', 'David', 'Edvin', 'Fanny', 'Gösta', 'Hedda', 'Ingvar', 'Jenny',
  'Kalle', 'Lova', 'Magnus', 'Nils', 'Olivia', 'Per', 'Ronja', 'Sixten', 'Tilde', 'Ulf',
  'Vera', 'Wilhelm', 'Ylva', 'Ture', 'Agnes', 'Birger', 'Dagny', 'Einar', 'Frida', 'Gunnar',
  'Hilda', 'Ivar', 'Juni', 'Knut', 'Livia', 'Malte', 'Nova', 'Otto', 'Saga', 'Valter',
] as const;

// Pairing below: last = (7j + ⌊j/40⌋) mod 41. For a fixed first name (j = a + 40k) that is
// 7a + 281k mod 41, and gcd(281, 41) = 1, so no first/last pair repeats before 40 × 41 names.
// (An earlier (⌊j/40⌋ + j) mod 41 collapsed to 80 names: 40 + 1 = 41. Caught by the
// 2,000-name uniqueness test, 2026-11-30.)
const LAST_NAMES = [
  'Almqvist', 'Bergman', 'Carlsson', 'Dahlberg', 'Ekström', 'Fransson', 'Grönberg', 'Hallberg',
  'Isaksson', 'Jakobsson', 'Kvist', 'Lindahl', 'Mattsson', 'Norén', 'Olofsson', 'Persson',
  'Quist', 'Rydberg', 'Strömberg', 'Torstensson', 'Uddén', 'Vikström', 'Wikander', 'Åström',
  'Öberg', 'Ahlgren', 'Borg', 'Cederlund', 'Dufva', 'Eklöf', 'Forsell', 'Granath', 'Hedin',
  'Ljung', 'Modig', 'Nordin', 'Palm', 'Rosén', 'Sjöstrand', 'Tidblad', 'Wallgren',
] as const;

/** The i-th synthetic name (0-based). Unique for every i. */
export function syntheticName(i: number): string {
  const f = FIRST_NAMES.length;
  const l = LAST_NAMES.length;
  const cycle = Math.floor(i / (f * l));
  const j = i % (f * l);
  const first = FIRST_NAMES[j % f]!;
  const last = LAST_NAMES[(7 * j + Math.floor(j / f)) % l]!;
  return cycle === 0 ? `${first} ${last}` : `${first} ${last} ${cycle + 1}`;
}

export interface NameAnonymizer {
  /** Synthetic replacement for a known name, or the name itself if it is not known. */
  name(real: string): string;
  /** Replaces every known full name, then every known name part, inside free text. */
  text(value: string): string;
  /** How many replacements `text` and `name` have made so far. */
  readonly replacements: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds an anonymizer over `names`, given in order of first appearance. Free text has full
 * names replaced, and single name parts too (two letters or more, whole words, case-sensitive,
 * so "Bo" is caught but the role "BO" is not), which scrubs a comment that names someone by
 * first name only. A part shared by two people maps to the first person's synthetic part.
 *
 * A synthetic name is skipped when its first or last name equals any part of any real name in
 * the input. MEASURED 2026-11-30: without this, one synthetic name equalled a real person's
 * full name in the real workbook, and common first names put real-looking people on screen.
 */
export function createNameAnonymizer(names: Iterable<string>): NameAnonymizer {
  const realNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const n = raw.trim();
    if (n && !seen.has(n)) {
      seen.add(n);
      realNames.push(n);
    }
  }
  const realTokens = new Set(realNames.flatMap((n) => n.split(/\s+/)));
  // The candidate pointer only moves forward, so the scan of the 40 × 41 list costs at most its
  // length in total. An upload that names every synthetic first (or last) name exhausts it; an
  // unbounded search then never ended (eighth PR #7 review: 40 such rows hung the request).
  // Past the list, fall back to "Anon N": each N is tried once and the real names hold finitely
  // many tokens, so a free one is found within |realTokens| + 1 steps.
  const listSize = FIRST_NAMES.length * LAST_NAMES.length;
  const full = new Map<string, string>();
  let candidate = 0;
  let fallback = 1;
  const free = (name: string) => !name.split(' ').some((t) => realTokens.has(t));
  for (const n of realNames) {
    let fake: string | null = null;
    while (fake === null && candidate < listSize) {
      const c = syntheticName(candidate++);
      if (free(c)) fake = c;
    }
    while (fake === null) {
      const c = `Anon ${fallback++}`;
      if (free(c)) fake = c;
    }
    full.set(n, fake);
  }
  const parts = new Map<string, string>();
  for (const [real, fake] of full) {
    const realParts = real.split(/\s+/);
    const fakeParts = fake.split(/\s+/);
    realParts.forEach((p, i) => {
      if (p.length < 2 || parts.has(p)) return;
      parts.set(p, fakeParts[Math.min(i, fakeParts.length - 1)]!);
    });
  }

  // Full names and single parts match in any letter case ("EXEMPEL", "exempel"). The one
  // exception: an all-caps match of three letters or fewer that is not the part's own spelling
  // ("BO" for the name "Bo") is read as an acronym — roles like PO, BA, UX — and left alone.
  const fullByLower = new Map([...full].map(([k, v]) => [k.toLowerCase(), v]));
  const partByLower = new Map<string, { real: string; fake: string }>();
  for (const [real, fake] of parts) {
    if (!partByLower.has(real.toLowerCase())) partByLower.set(real.toLowerCase(), { real, fake });
  }
  // One pass over one alternation — full names first, longest first, then parts — so a
  // synthetic name already written in is never matched again as a "real" part.
  const keys = [
    ...[...full.keys()].sort((x, y) => y.length - x.length),
    ...[...parts.keys()].sort((x, y) => y.length - x.length),
  ];
  // \p{L} boundaries: \b does not treat å, ä, ö as word characters.
  const re = keys.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(${keys.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    : null;

  let replacements = 0;
  return {
    name(real: string): string {
      const fake = full.get(real.trim());
      if (fake === undefined) return real;
      replacements++;
      return fake;
    },
    text(value: string): string {
      if (!re) return value;
      return value.replace(re, (m) => {
        let out = fullByLower.get(m.toLowerCase());
        if (out === undefined) {
          const part = partByLower.get(m.toLowerCase());
          const acronym = m.length <= 3 && m === m.toUpperCase() && m !== part?.real;
          out = part && !acronym ? part.fake : undefined;
        }
        if (out === undefined) return m;
        replacements++;
        return out;
      });
    },
    get replacements() {
      return replacements;
    },
  };
}
