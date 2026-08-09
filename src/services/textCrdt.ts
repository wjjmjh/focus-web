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
 * union by `p` with OR-ed tombstones — order-independent, idempotent, and
 * convergent (a state-based CRDT). The server does exactly that; only
 * clients ever *generate* positions.
 *
 * Known, accepted weakness of this family: two users typing at the same
 * spot at the same moment may interleave their characters.
 */

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Random per-window site id; part of every position this window creates. */
const SITE = Array.from({ length: 4 }, () => DIGITS[Math.floor(Math.random() * 36)]).join("");
let seq = 0;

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
  let upper = b;
  for (let i = 0; ; i++) {
    const da = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const db = upper !== "" && i < upper.length ? DIGITS.indexOf(upper[i]) : DIGITS.length;
    if (db - da > 1) {
      return prefix + DIGITS[Math.floor((da + db) / 2)];
    }
    if (db - da === 1) {
      // Adjacent digits: keep a's digit; below-b is then guaranteed by this
      // position, so only "greater than the rest of a" remains to satisfy.
      prefix += DIGITS[da];
      upper = "";
      continue;
    }
    prefix += DIGITS[da];
  }
}

function allocBetween(left: string, right: string): string {
  return midpoint(left, right) + uniqueSuffix();
}

/**
 * Globally unique fractional key strictly between two others ("" = open
 * bound). Also used for board sort orders: keys can always be generated
 * between any two neighbours, so columns never need renumbering — which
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

/** Builds a fresh document from plain text (used for legacy descriptions). */
export function crdtFromText(text: string): TextCrdtElement[] {
  const doc: TextCrdtElement[] = [];
  let left = "";
  for (const ch of text) {
    const p = allocBetween(left, "");
    doc.push({ p, c: ch });
    left = p;
  }
  return doc;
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
  // Diff as one replaced span: common prefix + common suffix.
  let prefix = 0;
  while (
    prefix < oldText.length &&
    prefix < newText.length &&
    oldText[prefix] === newText[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++;
  }
  const deleteCount = oldText.length - prefix - suffix;
  const inserted = newText.slice(prefix, newText.length - suffix);

  const next = doc.map((el) => ({ ...el }));
  // Map visible index → full index.
  const visible: number[] = [];
  next.forEach((el, i) => {
    if (!el.d) visible.push(i);
  });

  for (let k = 0; k < deleteCount; k++) {
    next[visible[prefix + k]].d = 1;
  }

  if (inserted.length > 0) {
    // Left bound: the element (tombstone or not) right before the insertion
    // point; right bound: the very next element in document order.
    const leftFull = prefix === 0 ? -1 : visible[prefix - 1];
    let leftP = leftFull >= 0 ? next[leftFull].p : "";
    const rightP = next[leftFull + 1]?.p ?? "";
    const fresh: TextCrdtElement[] = [];
    for (const ch of inserted) {
      const p = allocBetween(leftP, rightP);
      fresh.push({ p, c: ch });
      leftP = p;
    }
    next.splice(leftFull + 1, 0, ...fresh);
  }
  return next;
}

/**
 * State merge: union by position, tombstones win. Order-independent —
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
