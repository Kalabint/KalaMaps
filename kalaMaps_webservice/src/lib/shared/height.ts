/** A height of 0 with both neighbours farther from 0 than this, metres, cannot be meant. */
const NEAR_SEA_M = 50;

/**
 * The height column of one drive with the zeros a tracker sends for "no height"
 * as null. A 0 stays where a known height beside it is near sea level, and where
 * the drive has no other height at all.
 */
export function knownHeights(col: readonly (number | null)[]): (number | null)[] {
	// The nearest height that is not 0, after and before each place.
	const after = new Array<number | null>(col.length);
	let next: number | null = null;
	for (let i = col.length - 1; i >= 0; i--) {
		after[i] = next;
		if (col[i]) next = col[i];
	}
	let before: number | null = null;
	return col.map((v, i) => {
		if (v) before = v;
		if (v !== 0) return v;
		const beside = [before, after[i]].filter((h) => h !== null);
		return beside.length && beside.every((h) => Math.abs(h) > NEAR_SEA_M) ? null : v;
	});
}
