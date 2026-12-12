import type { TextCrdtElement } from "../shared/types";

/**
 * Sequence CRDT for task descriptions (Logoot/fractional-indexing family).
 *
 * Every character is an element with an immutable, globally unique position
 * string `p`; the visible text is the characters of all non-deleted
 * elements sorted by `p`. Deletion marks a tombstone (`d: 1`) and never
 * removes the element, so a concurrent insert next to it still knows where
 * it belongs.
 *
 * Positions are base-36 fraction strings, suffixed with a per-window site
 * id + counter, which makes every position unique and totally ordered by
 * plain string comparison. Merging two replicas is therefore just a set
 * union by `p` with OR-ed tombstones - order-independent, idempotent, and
 * convergent (a state-based CRDT). The server does exactly that; only
 * clients ever *generate* positions.
 *
 * Known, accepted weakness of this family: two users typing at the same
 * spot at the same moment may interleave their characters.
 */

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Random per-window site id; part of every position this window creates.
 * Ten base-36 characters (~3.7e15 values) make a birthday collision between
 * two windows practically impossible (C08).
 */
const SITE = Array.from({ length: 10 }, () => DIGITS[Math.floor(Math.random() * 36)]).join("");
let seq = 0;

/** Documents larger than this refuse further edits instead of degrading. */
export const MAX_TEXT_CHARS = 100_000;

/**
 * Tombstones never leave the document (resurrection-safety of the merge),
 * so lifetime editing grows it past the visible text. Inserts are refused
 * once the element count or serialized size nears what a sync record may
 * carry (8MiB server-side); deletions stay possible. These bounds keep
 * every honest document pushable - the alternative is a rejected push and
 * a quarantined task.
 */
export const MAX_DOC_ELEMENTS = 200_000;
// A fresh MAX_TEXT_CHARS document serializes to ~2.9M UTF-16 units, so the
// ceiling sits well above that but under the server record bound (JSON here
// is mostly ASCII, so UTF-8 bytes stay close to units: ~5MB < 8MiB).
const MAX_DOC_JSON_UNITS = 4_500_000;

function assertDocBounds(doc: TextCrdtElement[]): void {
  if (doc.length > MAX_DOC_ELEMENTS) {
    throw new Error("This description has too much edit history to be saved.");
  }
  // Serialization is the costly check; below 10k elements even worst-case
  // positions cannot reach the limit, so skip it for ordinary documents.
  if (doc.length > 10_000 && JSON.stringify(doc).length > MAX_DOC_JSON_UNITS) {
    throw new Error("This description has too much edit history to be saved.");
  }
}

function uniqueSuffix(): string {
  seq += 1;
  return SITE + seq.toString(36).padStart(4, "0");
}

/**
 * A base-36 string strictly between `a` and `b` (`""` = unbounded side).
 * The result always differs from `b` at a decisive digit, so any extension
 * of it (our unique suffix) still sorts strictly below `b`.
 */
export function midpoint(a: string, b: string): string {
  if (b !== "" && a >= b) throw new Error(`midpoint: bounds out of order (${a} >= ${b})`);
  let prefix = "";
  let from = 0;
  if (b !== "") {
    for (let i = 0; ; i++) {
      const da = i < a.length ? DIGITS.indexOf(a[i]) : 0;
      const db = i < b.length ? DIGITS.indexOf(b[i]) : DIGITS.length;
      if (db - da > 1) {
        return prefix + DIGITS[Math.floor((da + db) / 2)];
      }
      prefix += DIGITS[da];
      if (db - da === 1) {
        // Adjacent digits: keep a's digit; below-b is then guaranteed by this
        // position, so only "greater than the rest of a" remains to satisfy.
        from = i + 1;
        break;
      }
    }
  }
  // Only the lower bound constrains us. Raise the first raisable digit of
  // a's remainder: the result then beats `a` (and every extension of `a`)
  // at that digit while staying as short as possible. Picking a digit
  // *between* a's and the top instead (as this used to) converges on 'z'
  // and then grows an all-'z' prefix by one character every few appends,
  // which is how end-of-text edits once pushed positions past server bounds.
  for (let j = from; j < a.length; j++) {
    const d = DIGITS.indexOf(a[j]);
    if (d < DIGITS.length - 1) return prefix + a.slice(from, j) + DIGITS[d + 1];
  }
  // a's remainder is empty or all 'z': extend with a middle digit.
  return prefix + a.slice(from) + DIGITS[18];
}

function allocBetween(left: string, right: string): string {
  return midpoint(left, right) + uniqueSuffix();
}

/**
 * Globally unique fractional key strictly between two others ("" = open
 * bound). Also used for board sort orders: keys can always be generated
 * between any two neighbours, so columns never need renumbering - which
 * removes the renumber-races-a-concurrent-insert hazard entirely.
 */
export function positionBetween(left: string, right: string): string {
  return allocBetween(left, right);
}

export function textOf(doc: TextCrdtElement[]): string {
  let out = "";
  for (const el of doc) if (!el.d) out += el.c;
  return out;
}

/**
 * Builds a fresh document from plain text (used for legacy descriptions).
 * Deterministic: positions depend only on the text, never on the device, so
 * two replicas independently converting the same legacy description produce
 * identical elements and merging them cannot duplicate the text (C08).
 *
 * Positions are "i" + fixed-width base-36 index + "0legacy": flat, so even
 * a MAX_TEXT_CHARS conversion stays a dozen characters per position
 * (chaining midpoint per character, as this used to, crossed server bounds
 * at ~1k characters of text). The width is derived from the text length,
 * which both replicas share, keeping the C08 determinism.
 */
export function crdtFromText(text: string): TextCrdtElement[] {
  assertTextSize(text);
  const chars = [...text];
  const width = Math.max(0, chars.length - 1).toString(36).length;
  return chars.map((ch, index) => ({
    p: "i" + index.toString(36).padStart(width, "0") + "0legacy",
    c: ch,
  }));
}

function assertTextSize(text: string): void {
  if (text.length > MAX_TEXT_CHARS) {
    throw new Error("This description is too long to be saved.");
  }
}

/**
 * Translates a textarea edit (old string → new string) into CRDT
 * operations: tombstones the removed span, allocates positions for the
 * inserted one. Returns a new, sorted document.
 */
export function applyTextEdit(
  doc: TextCrdtElement[],
  oldText: string,
  newText: string,
): TextCrdtElement[] {
  assertTextSize(newText);
  // Elements hold one code point each (crdtFromText iterates code points),
  // so the diff must use the same unit. UTF-16 indexes would split
  // surrogate pairs: emoji edits then tombstone the wrong elements or
  // insert at the wrong offset.
  const oldChars = [...oldText];
  const newChars = [...newText];
  // Diff as one replaced span: common prefix + common suffix.
  let prefix = 0;
  while (
    prefix < oldChars.length &&
    prefix < newChars.length &&
    oldChars[prefix] === newChars[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldChars.length - prefix &&
    suffix < newChars.length - prefix &&
    oldChars[oldChars.length - 1 - suffix] === newChars[newChars.length - 1 - suffix]
  ) {
    suffix++;
  }
  const deleteCount = oldChars.length - prefix - suffix;
  const inserted = newChars.slice(prefix, newChars.length - suffix);

  const next = doc.map((el) => ({ ...el }));
  // Map visible index → full index.
  const visible: number[] = [];
  next.forEach((el, i) => {
    if (!el.d) visible.push(i);
  });

  for (let k = 0; k < deleteCount; k++) {
    const idx = visible[prefix + k];
    // A stale caller (doc no longer matching oldText) must degrade to a
    // partial edit, never crash the editor.
    if (idx !== undefined) next[idx].d = 1;
  }

  if (inserted.length > 0) {
    // Left bound: the element (tombstone or not) right before the insertion
    // point; right bound: the very next element in document order.
    const leftFull = prefix === 0 ? -1 : visible[prefix - 1];
    const leftP = leftFull >= 0 ? next[leftFull].p : "";
    const rightP = next[leftFull + 1]?.p ?? "";
    // One shared base for the whole run, ordered by a fixed-width index:
    // every position is an extension of the base, so all sit strictly
    // between the bounds, and a long paste stays as flat as a single
    // character (chaining midpoint per character deepened each one).
    const base = midpoint(leftP, rightP);
    const width = (inserted.length - 1).toString(36).length;
    const fresh: TextCrdtElement[] = inserted.map((ch, k) => ({
      // (inserted is a code-point array, matching one element per point.)
      p: base + k.toString(36).padStart(width, "0") + uniqueSuffix(),
      c: ch,
    }));
    next.splice(leftFull + 1, 0, ...fresh);
    // Only inserts grow the document; refusing them (never deletions)
    // keeps an oversized document reducible.
    assertDocBounds(next);
  }
  return next;
}

/**
 * State merge: union by position, tombstones win. Order-independent -
 * exists client-side only for tests/symmetry; the server does the same.
 */
export function mergeCrdt(a: TextCrdtElement[], b: TextCrdtElement[]): TextCrdtElement[] {
  const byP = new Map<string, TextCrdtElement>();
  for (const el of a) byP.set(el.p, { ...el });
  for (const el of b) {
    const existing = byP.get(el.p);
    if (!existing) byP.set(el.p, { ...el });
    else if (el.d) existing.d = 1;
  }
  return [...byP.values()].sort((x, y) => (x.p < y.p ? -1 : x.p > y.p ? 1 : 0));
}
