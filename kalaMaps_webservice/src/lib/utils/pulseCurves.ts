/**
 * Cumulative-distance curves for the Pulse chart: x = hours since local
 * midnight, y = km travelled so far that day.
 */

export type Curve = [number, number][];

/** Width of one /api/pulse series bucket, hours. */
export const BUCKET_H = 5 / 60;

/** Local midnight of a YYYY-MM-DD label in the browser's zone, epoch ms. */
export function localMidnight(day: string): number {
	return new Date(`${day}T00:00:00`).getTime();
}

/**
 * One curve per day label from [bucket start ms, metres] buckets (ascending).
 * Flat between buckets, rising across each bucket. The day containing `endMs`
 * ends at that instant instead of at midnight.
 */
export function dayCurves(
	days: string[],
	series: [number, number][],
	endMs: number | null
): Map<string, Curve> {
	const out = new Map<string, Curve>();
	let j = 0;
	for (let i = 0; i < days.length; i++) {
		const s = localMidnight(days[i]);
		const e = i + 1 < days.length ? localMidnight(days[i + 1]) : s + 86_400_000;
		const lenH = (e - s) / 3_600_000;
		const curve: Curve = [[0, 0]];
		let km = 0;
		while (j < series.length && series[j][0] < e) {
			const [t, m] = series[j++];
			if (t < s) continue;
			const h = (t - s) / 3_600_000;
			curve.push([h, km]);
			km += m / 1000;
			curve.push([Math.min(h + BUCKET_H, lenH), km]);
		}
		const endH = endMs !== null && endMs >= s && endMs < e ? (endMs - s) / 3_600_000 : lenH;
		curve.push([Math.max(endH, curve[curve.length - 1][0]), km]);
		out.set(days[i], curve);
	}
	return out;
}

/** km at hour h, linear inside a bucket; the last value past the curve's end. */
export function cumAt(curve: Curve, h: number): number {
	if (curve.length === 0) return 0;
	if (h <= curve[0][0]) return curve[0][1];
	for (let i = 1; i < curve.length; i++) {
		const [x1, y1] = curve[i];
		if (h <= x1) {
			const [x0, y0] = curve[i - 1];
			return x1 > x0 ? y0 + ((y1 - y0) * (h - x0)) / (x1 - x0) : y1;
		}
	}
	return curve[curve.length - 1][1];
}

/** Pointwise median of the curves every stepH hours over 0..24; empty for no curves. */
export function medianCurve(curves: Curve[], stepH = 0.25): Curve {
	if (curves.length === 0) return [];
	const out: Curve = [];
	const n = Math.round(24 / stepH);
	for (let k = 0; k <= n; k++) {
		const h = k * stepH;
		const v = curves.map((c) => cumAt(c, h)).sort((a, b) => a - b);
		const mid = v.length >> 1;
		out.push([h, v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2]);
	}
	return out;
}

/** A day under this reads as 0.0 km: it is no day with distance. */
const SHOWN_KM = 0.05;

/**
 * The km the distance chart's scale has to hold: the chosen day, the median's end
 * and three quarters of the other days that have distance. The longest of four or
 * more is left to be cut off, so that it does not flatten the rest.
 */
export function scaleKm(dayKm: number, typicalKm: number, others: Curve[]): number {
	const driven = others
		.map((c) => cumAt(c, 24))
		.filter((km) => km >= SHOWN_KM)
		.sort((a, b) => a - b);
	const most = driven.length ? driven[Math.ceil(driven.length * 0.75) - 1] : 0;
	return Math.max(dayKm, typicalKm, most);
}

/** Days with distance, counted back from the last day; a still-empty last day is skipped. */
export function movingStreak(distanceByDay: number[]): number {
	let i = distanceByDay.length - 1;
	if (i >= 0 && distanceByDay[i] <= 0) i--;
	let n = 0;
	while (i >= 0 && distanceByDay[i] > 0) {
		n++;
		i--;
	}
	return n;
}

/** Round step of 1/2/2.5/5 x 10^k giving at most `ticks` intervals up to max. */
export function niceStep(max: number, ticks = 4): number {
	const raw = Math.max(max, 1e-9) / ticks;
	const pow = 10 ** Math.floor(Math.log10(raw));
	return ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
}

/** "4.2" below 100 km, "123" above. */
export function fmtKm(km: number): string {
	return km < 100 ? km.toFixed(1) : String(Math.round(km));
}

/** Plot width inside the margins. A container measured at 0 px (hidden, mid-switch) gives 0, never negative. */
export function plotWidth(w: number, ml: number, mr: number): number {
	return Math.max(0, w - ml - mr);
}
