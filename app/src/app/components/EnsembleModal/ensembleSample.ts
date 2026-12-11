/**
 * Arithmetic over the chain's stored random plans (`sample.json`): drawing a
 * hundred of them, reading an assignment, and binning their values the way
 * `histograms.json` bins the whole run.
 */

/** Matches `ZONE_CHAR_OFFSET` in `pipelines/ensembles/chain_package.py`. */
const ZONE_CHAR_OFFSET = 48;

/** `size` distinct indices below `total`, increasing; all of them when `size >= total`. */
export const drawSample = (
  total: number,
  size: number,
  random: () => number = Math.random
): number[] => {
  const indices = Array.from({length: total}, (_, index) => index);
  const take = Math.min(size, total);
  // A partial Fisher-Yates shuffle: the first `take` slots end up a uniform draw.
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(random() * (total - i));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices.slice(0, take).sort((a, b) => a - b);
};

/** The app's 1-based zone number of every unit. */
export const decodeAssignment = (encoded: string): number[] =>
  Array.from(encoded, character => character.charCodeAt(0) - ZONE_CHAR_OFFSET);

/**
 * The share of `values` in each bin of `edges`. Bins are half-open except the
 * last, which includes its upper edge; a value outside every bin counts in
 * none, so the shares may sum to less than 1.
 */
export const binShares = (values: number[], edges: number[]): number[] => {
  const bins = edges.length - 1;
  const counts = new Array<number>(Math.max(0, bins)).fill(0);
  if (bins < 1 || values.length === 0) return counts;
  const lo = edges[0];
  const hi = edges[bins];
  for (const value of values) {
    if (!(value >= lo && value <= hi)) continue;
    // Edges are evenly spaced, so the guess is at most one bin off.
    let bin = Math.min(bins - 1, Math.floor(((value - lo) / (hi - lo)) * bins));
    while (bin > 0 && value < edges[bin]) bin--;
    while (bin < bins - 1 && value >= edges[bin + 1]) bin++;
    counts[bin]++;
  }
  return counts.map(count => count / values.length);
};

/** Counts as shares of their own total; all zero for an empty histogram. */
export const countShares = (counts: number[]): number[] => {
  const total = counts.reduce((sum, count) => sum + count, 0);
  return counts.map(count => (total ? count / total : 0));
};
