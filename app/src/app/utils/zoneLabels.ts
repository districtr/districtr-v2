import {MAX_COMMUNITY_NAME_LENGTH, sanitizeCommunityName} from './sanitize';

/** Stored district labels, keyed by district number: {"3": "North Shore"}. */
export type ZoneAliases = Record<string, string> | null | undefined;

/**
 * What users see for a district: its stored label, or its number as the default
 * label. The internal number is otherwise never shown.
 */
export const zoneLabel = (zone: number, aliases: ZoneAliases) => aliases?.[zone] ?? String(zone);

/** A district's name in a heading: its label, or "District 3" for a default one. */
export const districtHeading = (zone: number, aliases: ZoneAliases) =>
  aliases?.[zone] ?? `District ${zone}`;

/**
 * The label as it would be stored: the server's sanitizer and 40-character cap,
 * cut by code point like the server (a UTF-16 slice can split an emoji, and the
 * lone surrogate would fail every later save).
 */
export const cleanZoneLabel = (raw: string) =>
  // trimEnd: a cut can end on a space the next cleaning would strip.
  Array.from(sanitizeCommunityName(raw)).slice(0, MAX_COMMUNITY_NAME_LENGTH).join('').trimEnd();

/** Labels compare case-insensitively; the server's twin uses str.lower(). */
const labelKey = (label: string) => label.toLowerCase();

/**
 * The district (other than `zone`) that would share `zone`'s label if it were
 * `label` (already cleaned; blank means the default, its number), or null.
 */
export const findLabelConflict = (
  zone: number,
  label: string,
  aliases: ZoneAliases,
  numDistricts: number
): number | null => {
  const key = labelKey(label || String(zone));
  for (let other = 1; other <= numDistricts; other++) {
    if (other !== zone && labelKey(zoneLabel(other, aliases)) === key) return other;
  }
  return null;
};

/**
 * `label` (already cleaned; blank means the default, its number) if no other
 * district has it, else the first free `label_2`, `label_3`, … — the base cut
 * so the suffix fits the length cap. Renames never fail on a collision.
 */
export const uniqueZoneLabel = (
  zone: number,
  label: string,
  aliases: ZoneAliases,
  numDistricts: number
) => {
  const base = label || String(zone);
  if (findLabelConflict(zone, base, aliases, numDistricts) === null) return label;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const cut = Array.from(base).slice(0, MAX_COMMUNITY_NAME_LENGTH - suffix.length);
    const candidate = cut.join('').trimEnd() + suffix;
    if (findLabelConflict(zone, candidate, aliases, numDistricts) === null) return candidate;
  }
};

/** Stored labels for districts 1..numDistricts only. */
export const aliasesWithin = (aliases: ZoneAliases, numDistricts: number) =>
  Object.fromEntries(
    Object.entries(aliases ?? {}).filter(([zone]) => {
      const n = Number(zone);
      return Number.isInteger(n) && n >= 1 && n <= numDistricts;
    })
  );

/**
 * Labels after the district count changes: labels past the count are dropped,
 * and a new district whose default label (its number) another district already
 * uses gets the smallest unused number as its label instead, so labels stay
 * unique without blocking the change.
 */
export const aliasesForCount = (aliases: ZoneAliases, prevCount: number, numDistricts: number) => {
  const next: Record<string, string> = aliasesWithin(aliases, numDistricts);
  for (let zone = prevCount + 1; zone <= numDistricts; zone++) {
    if (findLabelConflict(zone, '', next, numDistricts) === null) continue;
    let candidate = 1;
    while (findLabelConflict(zone, String(candidate), next, numDistricts) !== null) candidate++;
    next[zone] = String(candidate);
  }
  return next;
};

/**
 * The renumbering a reorder makes: the district in row i becomes district i + 1.
 * Old number -> new number, for the districts whose number changes.
 */
export const renumberingForOrder = (order: readonly number[]) =>
  new Map(order.map((zone, i) => [zone, i + 1] as const).filter(([from, to]) => from !== to));

/**
 * Labels after a renumbering (old number -> new): each label moves with its
 * district, and one equal to the new number is dropped as the default. A
 * district whose new number another district has as its label takes the
 * smallest free number instead, as in aliasesForCount.
 */
export const renumberedAliases = (
  aliases: ZoneAliases,
  renumber: ReadonlyMap<number, number>,
  numDistricts: number
) => {
  const next: Record<string, string> = {};
  Object.entries(aliases ?? {}).forEach(([zone, label]) => {
    const to = renumber.get(Number(zone)) ?? Number(zone);
    if (label !== String(to)) next[to] = label;
  });
  for (let zone = 1; zone <= numDistricts; zone++) {
    if (zone in next || findLabelConflict(zone, '', next, numDistricts) === null) continue;
    let candidate = 1;
    while (findLabelConflict(zone, String(candidate), next, numDistricts) !== null) candidate++;
    next[zone] = String(candidate);
  }
  return next;
};

// LemmaScript models every number as an integer, so it has no Number.isInteger.
// This gives the proofs below an unknown answer to reason over.
//@ extern Number.isInteger
declare function isInteger(n: number): boolean;

/**
 * District numbers in panel order. The stored order is cleaned on read: numbers
 * outside 1..numDistricts and repeats are dropped, and missing districts are
 * appended in numeric order, so a changed district count just works.
 */
export const normalizeZoneOrder = (
  order: readonly number[] | null | undefined,
  numDistricts: number
) => {
  //@ verify
  //@ ensures forall(i: nat, i < \result.length ==> 1 <= \result[i] && \result[i] <= numDistricts)
  //@ ensures forall(i: nat, j: nat, i < j && j < \result.length ==> \result[i] !== \result[j])
  //@ ensures forall(z: int, 1 <= z && z <= numDistricts ==> \result.includes(z))
  //@ ensures order != null && forall(i: nat, i < order.length ==> Number.isInteger(order[i]) && 1 <= order[i] && order[i] <= numDistricts) && forall(i: nat, j: nat, i < j && j < order.length ==> order[i] !== order[j]) && forall(z: int, 1 <= z && z <= numDistricts ==> order.includes(z)) ==> \result.length === order.length && forall(i: nat, i < order.length ==> \result[i] === order[i])
  const seen = new Set<number>();
  const zones: number[] = [];
  for (const zone of order ?? []) {
    if (Number.isInteger(zone) && zone >= 1 && zone <= numDistricts && !seen.has(zone)) {
      seen.add(zone);
      zones.push(zone);
    }
  }
  for (let zone = 1; zone <= numDistricts; zone++) {
    if (!seen.has(zone)) zones.push(zone);
  }
  return zones;
};

/**
 * A color scheme (indexed by district number - 1) that gives the panel's rows
 * `colors` in order: the first row gets the first color. Slots past the order
 * keep their own color.
 */
export const colorsInZoneOrder = (colors: readonly string[], order: readonly number[]) => {
  const scheme = [...colors];
  order.forEach((zone, i) => (scheme[zone - 1] = colors[i]));
  return scheme;
};

/** `order` with `zone` moved to the position `target` holds now (a list reorder). */
export const moveZoneInOrder = (order: readonly number[], zone: number, target: number) => {
  //@ verify
  //@ ensures perm(\result, order)
  //@ ensures order.includes(zone) && order.includes(target) ==> \result[order.indexOf(target)] === zone
  const from = order.indexOf(zone);
  const to = order.indexOf(target);
  if (from === -1 || to === -1 || from === to) return [...order];
  // Slices instead of splice, which LemmaScript does not model.
  const rest = [...order.slice(0, from), ...order.slice(from + 1)];
  return [...rest.slice(0, to), zone, ...rest.slice(to)];
};

/**
 * Lowering the count to `count` removes the districts numbered above it. This
 * is the swap (old number -> new number, both ways) that gives those numbers to
 * the panel's last rows instead, so the rows the user sees at the bottom go.
 * `order` is a full panel order (see normalizeZoneOrder).
 */
export const swapsToDropLastRows = (order: readonly number[], count: number) => {
  const keptAbove = order.slice(0, count).filter(zone => zone > count);
  const droppedWithin = order.slice(count).filter(zone => zone <= count);
  return new Map(
    keptAbove.flatMap((zone, i) => [
      [zone, droppedWithin[i]],
      [droppedWithin[i], zone],
    ])
  );
};

/** Sort comparator for rows by a district's place in the panel order. */
export const byZoneOrder = (order: readonly number[]) => {
  const position = new Map(order.map((zone, i) => [zone, i]));
  return (a: number, b: number) =>
    (position.get(a) ?? Number.MAX_SAFE_INTEGER) - (position.get(b) ?? Number.MAX_SAFE_INTEGER) ||
    a - b;
};

/** Labels this long or shorter fit in a round badge or swatch, like numbers did. */
export const fitsBadge = (label: string) => Array.from(label).length <= 3;

/** Labels made only of ASCII digits double as number-key shortcuts. */
export const isDigitLabel = (label: string) => /^[0-9]+$/.test(label);

/** A plan's districts in panel order, with their labels and color-scheme
 * indexes (zone - 1), for district pickers. */
export const orderedZoneLabels = (
  mapDocument:
    | {
        num_districts?: number | null;
        map_metadata?: {zone_aliases?: ZoneAliases; zone_order?: number[] | null} | null;
      }
    | null
    | undefined
) =>
  normalizeZoneOrder(mapDocument?.map_metadata?.zone_order, mapDocument?.num_districts ?? 0).map(
    zone => ({
      zone,
      index: zone - 1,
      label: zoneLabel(zone, mapDocument?.map_metadata?.zone_aliases),
    })
  );
