/**
 * A trip's data quality (/api/trip-replay/:id/extent `quality`, measured on
 * km_pruned at full detail) and the warnings it earns.
 */
export interface TripQuality {
	fixes: number;
	/** Steps of at least 30 s and 10x the median step that also cover 200 m. */
	gaps: number;
	gapS: number;
	/** Share of the trip's straight-line distance that falls inside gaps, 0..1. */
	gapShare: number;
	longestGapS: number;
	/** p90 distance of a fix from the chord of its neighbours, metres (steps <= 5 s). */
	scatterP90M: number | null;
	/**
	 * Distance across the course from the centroid of other traversals nearby
	 * (median and p90 over sampled moving fixes); null where no corridor is known.
	 */
	offsetP50M: number | null;
	offsetP90M: number | null;
}

/** Share of distance in gaps from which the trip is flagged. Clean trips: 3-4 %. */
export const GAP_SHARE_WARN = 0.15;
/** p90 off-chord scatter from which positions count as jittery. Clean trips: 0.7-3.7 m; jittery 6.5 and 96 m. */
export const SCATTER_WARN_M = 5;
/** Median corridor offset from which the trip is flagged. Clean trips: 2.3-2.9 m; bad: 6.2-6.9 m. */
export const OFFSET_WARN_M = 4.5;

function minutes(s: number): string {
	return s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`;
}

/** One line per problem, most severe first; empty for a clean trip. */
export function qualityWarnings(q: TripQuality | null | undefined): string[] {
	if (!q) return [];
	const out: string[] = [];
	if (q.gapShare >= GAP_SHARE_WARN)
		out.push(
			`No fixes over ${Math.round(q.gapShare * 100)} % of the distance (${q.gaps} gap${q.gaps === 1 ? '' : 's'}, longest ${minutes(q.longestGapS)})`
		);
	if (q.scatterP90M != null && q.scatterP90M >= SCATTER_WARN_M)
		out.push(`Jittery positions (p90 ${q.scatterP90M.toFixed(1)} m off the path)`);
	if (q.offsetP50M != null && q.offsetP50M >= OFFSET_WARN_M)
		out.push(
			`Off the known corridor (median ${q.offsetP50M.toFixed(1)} m, p90 ${(q.offsetP90M ?? 0).toFixed(0)} m)`
		);
	return out;
}
