// How many positions a device has stored: the shape the progress feed carries and its
// wording on Settings > Stored data.

/** 'estimate' from the database's statistics, 'exact' counted, 'atLeast' the count's bound. */
export interface PointCount {
	n: number;
	kind: 'estimate' | 'exact' | 'atLeast';
}

export interface DevicePoints {
	/** Raw positions in the input cache (km_positions). */
	raw: PointCount;
	/** Positions kept after pruning (km_pruned). */
	kept: PointCount;
}

/** 0-999 as is, then k and M: one decimal below 10, whole numbers above. */
export function shortCount(n: number): string {
	if (n < 1000) return String(n);
	let v = n / 1000;
	let unit = 'k';
	if (Math.round(v) >= 1000) {
		v /= 1000;
		unit = 'M';
	}
	return `${v < 9.95 ? v.toFixed(1) : Math.round(v)} ${unit}`;
}

const PREFIX = { estimate: '≈ ', exact: '', atLeast: '≥ ' };

const amount = (c: PointCount) => `${PREFIX[c.kind]}${shortCount(c.n)}`;

/**
 * The two counts of a device's progress line and their tooltip; null while unknown.
 * `windowLabel` is the History choice ("Last 30 days") of a device that has one.
 */
export function pointsLabel(
	points: DevicePoints | undefined,
	windowLabel: string | null = null
): { raw: string; kept: string; title: string } | null {
	if (!points) return null;
	const { raw, kept } = points;
	const scope = windowLabel ? ` (covers only ${windowLabel.toLowerCase()})` : '';
	return {
		raw: shortCount(raw.n),
		kept: shortCount(kept.n),
		title: `Input cache: ${amount(raw)}${scope}\nThinned positions: ${amount(kept)}`
	};
}
