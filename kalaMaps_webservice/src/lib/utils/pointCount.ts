// How many positions a device has stored: the shape the progress feed carries and its
// wording on Settings > Devices.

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
 * The line under a device's progress bar and its tooltip; null without any position.
 * The line gives the raw count, or the kept one once the cache holds nothing.
 * `windowLabel` is the History choice ("Last 30 days") of a device that has one.
 */
export function pointsLabel(
	points: DevicePoints | undefined,
	windowLabel: string | null = null
): { text: string; title: string } | null {
	if (!points) return null;
	const { raw, kept } = points;
	const shown = raw.n > 0 ? raw : kept;
	if (shown.n <= 0) return null;
	const scope = windowLabel ? ` (covers only ${windowLabel.toLowerCase()})` : '';
	return {
		text: `${amount(shown)} ${shown.n === 1 ? 'point' : 'points'}`,
		title: `Raw positions in the input cache: ${amount(raw)}${scope}\nPositions kept after pruning: ${amount(kept)}`
	};
}
