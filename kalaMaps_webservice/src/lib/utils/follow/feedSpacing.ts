// How often a live feed sends, told from its own gaps.

/** A gap under this share of the usual spacing, and under PAIR_MAX_MS, makes a pair: a
 *  second record a tracker writes right after its regular one. */
const PAIR_SHARE = 0.25;
/** Fixes further apart are never a pair: after long gaps the usual spacing is that of a
 *  stand, and the driving that follows keeps every fix. */
const PAIR_MAX_MS = 1000;

/** Two fixes closer in time than this are a pair, in a feed of this usual spacing. */
export const pairBelow = (spacingMs: number): number =>
	Math.min(PAIR_MAX_MS, PAIR_SHARE * spacingMs);

/** The median of the gaps that are not a pair's own, told by the upper quartile, which
 *  stays a regular gap while up to three in four are pairs; 0 without gaps. */
export function usualSpacing(gaps: readonly number[]): number {
	if (!gaps.length) return 0;
	const sorted = [...gaps].sort((p, q) => p - q);
	const min = pairBelow(sorted[Math.floor(0.75 * sorted.length)]);
	const regular = sorted.filter((g) => g >= min);
	return regular[regular.length >> 1];
}
