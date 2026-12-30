/**
 * A set of marked drives: what they add up to, computed from the drive rows
 * the list already has. Values a drive does not carry (null, undefined or not a number) are
 * left out of their sums rather than counted as zero, and a figure nothing
 * could be computed from is null, not zero.
 */

/** The drive fields the summary reads; the list's Drive satisfies it. */
export interface SummaryDrive {
	startedAt: number;
	endedAt: number;
	durationS: number | null;
	distanceM: number | null;
	maxKmh: number | null;
	/** Seconds above the moving floor, when the drive data carries them. */
	movingS?: number | null;
}

export interface DriveSummary {
	/** How many drives the selection holds. */
	n: number;
	/** Metres and seconds summed over the drives that carry them. */
	m: number;
	s: number;
	/** Seconds above the moving floor, summed; null when no drive carries them. */
	movingS: number | null;
	/** Total distance over total duration, km/h rounded; null without a duration. */
	avgKmh: number | null;
	/** The highest of the drives' maxima, km/h; null when none carries one, or it is below avgKmh. */
	topKmh: number | null;
	/** The earliest start and the latest end, epoch ms. */
	firstStart: number;
	lastEnd: number;
}

const num = (v: unknown): v is number => typeof v === 'number' && isFinite(v);

/**
 * The top speed to show beside an average. It comes from the fixes' own speeds,
 * the average from distance over time: a maximum below the average is none.
 */
export function topSpeed(maxKmh: number | null | undefined, avgKmh: number | null): number | null {
	if (!num(maxKmh)) return null;
	return avgKmh !== null && Math.round(maxKmh) < Math.round(avgKmh) ? null : maxKmh;
}

/** A drive's top speed as shown: against its own distance over duration. */
export const driveTopKmh = (d: { maxKmh: number; distanceM: number; durationS: number }) =>
	topSpeed(d.maxKmh, d.durationS > 0 ? d.distanceM / 1000 / (d.durationS / 3600) : null);

/** The selection's summary, or null for an empty selection. */
export function summarizeDrives(drives: readonly SummaryDrive[]): DriveSummary | null {
	if (!drives.length) return null;
	let m = 0;
	let s = 0;
	let movingS: number | null = null;
	let topKmh: number | null = null;
	for (const d of drives) {
		if (num(d.distanceM)) m += d.distanceM;
		if (num(d.durationS)) s += d.durationS;
		if (num(d.movingS)) movingS = (movingS ?? 0) + d.movingS;
		if (num(d.maxKmh)) topKmh = topKmh === null ? d.maxKmh : Math.max(topKmh, d.maxKmh);
	}
	const avgKmh = s > 0 ? Math.round(m / 1000 / (s / 3600)) : null;
	return {
		n: drives.length,
		m,
		s,
		movingS,
		avgKmh,
		topKmh: topSpeed(topKmh, avgKmh),
		firstStart: Math.min(...drives.map((d) => d.startedAt)),
		lastEnd: Math.max(...drives.map((d) => d.endedAt))
	};
}
