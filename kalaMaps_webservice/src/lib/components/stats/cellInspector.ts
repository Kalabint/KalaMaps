// Cell-inspector logic for the Traffic map: windrose petal math. The petals are
// the cell's direction bins as the statistics store them, from the cell's own
// geometry (km_dir_bins): their centres, starts and widths come with the data
// (/api/h3-cell-dir); nothing here assumes 30° or 12 bins. Bins differ in width,
// so a petal shows dwell per degree.

import { getResolution } from 'h3-js';
import { turboHex } from '$lib/utils/colormap';

// One tile datum from /api/h3-cells (all fields the endpoint SELECTs).
// Percentiles are null under a direction filter at r10 (by_dir carries no
// tdigest) — render "—", don't coalesce to 0.
export interface CellScalars {
	h3_index: string;
	n?: number;
	mean_speed?: number | null;
	occ?: number | null;
	accel_share?: number | null;
	brake_share?: number | null;
	p10?: number | null;
	p50?: number | null;
	p90?: number | null;
}

// One row from /api/h3-cell-dir: a bin of that cell (its id means a direction
// only within the cell), with its centre, start and width in degrees.
export interface DirBin {
	direction_bin: number;
	n: number;
	t: number;
	mean_speed: number | null;
	centre: number;
	lo: number;
	width: number;
}

export interface Petal {
	startAngle: number; // compass degrees, petal wedge span
	endAngle: number;
	radius: number; // 0–1, dwell per degree against the fullest petal (sqrt: area ∝ dwell)
	color: string;
	meanSpeed: number | null;
	t: number;
}

// Fixed color cap (km/h) so pinned-vs-hover windroses stay comparable;
// 130 spreads city/road speeds over the ramp better than the page's 200
// p50 cap would (petals would sit in the bottom fifth of turbo).
export const WINDROSE_SPEED_CMAX = 130;

export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const lat1r = (lat1 * Math.PI) / 180;
	const lat2r = (lat2 * Math.PI) / 180;
	const dlon = ((lon2 - lon1) * Math.PI) / 180;
	const x = Math.sin(dlon) * Math.cos(lat2r);
	const y = Math.cos(lat1r) * Math.sin(lat2r) - Math.sin(lat1r) * Math.cos(lat2r) * Math.cos(dlon);
	return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
}

// Windrose data is stored at r10 (km_h3_agg_by_dir) and r12 (km_h3_agg);
// coarser cells have no per-direction rollup.
export function dirResolution(h3Index: string): 10 | 12 | null {
	const r = getResolution(h3Index);
	return r === 10 || r === 12 ? r : null;
}

export function windrosePetals(bins: DirBin[]): Petal[] {
	// dwell per degree: a wider bin collects more of the same traffic
	const density = bins.map((b) => (b.t > 0 && b.width > 0 ? b.t / b.width : 0));
	const maxD = Math.max(...density, 0);
	return bins.map((b, idx) => ({
		startAngle: b.lo,
		endAngle: (b.lo + b.width) % 360,
		// sqrt: a petal is a wedge, so area ∝ radius² — sqrt keeps AREA
		// proportional to dwell instead of exaggerating the leader.
		radius: maxD > 0 ? Math.sqrt(density[idx] / maxD) : 0,
		color:
			b.mean_speed !== null
				? turboHex(Math.min(b.mean_speed / WINDROSE_SPEED_CMAX, 1))
				: 'transparent',
		meanSpeed: b.mean_speed,
		t: b.t
	}));
}

// Annular-wedge SVG path in compass orientation (0° = N, clockwise).
export function petalPath(
	cx: number,
	cy: number,
	rInner: number,
	rOuter: number,
	startDeg: number,
	endDeg: number
): string {
	const pt = (r: number, deg: number): [number, number] => {
		const rad = (deg * Math.PI) / 180;
		return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
	};
	const span = (((endDeg - startDeg) % 360) + 360) % 360;
	const large = span > 180 ? 1 : 0;
	const [x1, y1] = pt(rOuter, startDeg);
	const [x2, y2] = pt(rOuter, endDeg);
	const [x3, y3] = pt(rInner, endDeg);
	const [x4, y4] = pt(rInner, startDeg);
	return (
		`M ${x1.toFixed(2)} ${y1.toFixed(2)} ` +
		`A ${rOuter} ${rOuter} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} ` +
		`L ${x3.toFixed(2)} ${y3.toFixed(2)} ` +
		`A ${rInner} ${rInner} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`
	);
}

// Dwell seconds → compact human unit for the scalar grid.
export function fmtDwell(seconds: number | null | undefined): string {
	if (seconds == null) return '—';
	if (seconds >= 36_000) return `${Math.round(seconds / 3600)}h`;
	if (seconds >= 3600) return `${(seconds / 3600).toFixed(1)}h`;
	if (seconds >= 60) return `${Math.round(seconds / 60)}min`;
	return `${Math.round(seconds)}s`;
}
