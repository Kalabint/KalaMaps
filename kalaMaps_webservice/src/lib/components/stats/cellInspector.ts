// Cell-inspector logic for the Traffic map: H3-aligned direction-bin
// geometry and windrose petal math.
//
// cellBinCenters is a port of future_position_stats/h3_utils.py
// cell_bin_centers — the ingestor hard-assigns direction_bin by these
// centers (6 neighbor-edge bearings + 6 vertex midpoints, sorted), so the
// windrose MUST derive the same per-cell bearings or petals point wrong.
// The bins are ~12% non-uniform in width (28.4°–31.7° at r12), which biases
// raw dwell counts by bin width; petal radii are width-normalized
// (t × 30/width) per the recorded read-time correction.

import { cellToLatLng, gridDisk, getResolution } from 'h3-js';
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

// One row from /api/h3-cell-dir.
export interface DirBin {
	direction_bin: number;
	n: number;
	t: number;
	mean_speed: number | null;
}

export interface Petal {
	startAngle: number; // compass degrees, petal wedge span
	endAngle: number;
	radius: number; // 0–1, width-normalized dwell share (sqrt: area ∝ dwell)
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

export function circMid(a: number, b: number): number {
	// Midpoint of the shortest arc from a toward b (matches h3_utils.circ_mid:
	// (a + ((b - a) % 360) / 2) % 360 with Python's non-negative modulo).
	const fwd = (((b - a) % 360) + 360) % 360;
	return (a + fwd / 2) % 360;
}

const _binCache = new Map<string, number[]>();

export function cellBinCenters(h3Index: string): number[] {
	const cached = _binCache.get(h3Index);
	if (cached) return cached;
	const [clat, clon] = cellToLatLng(h3Index);
	const edgeB = gridDisk(h3Index, 1)
		.filter((c) => c !== h3Index)
		.map((c) => {
			const [nlat, nlon] = cellToLatLng(c);
			return bearingDeg(clat, clon, nlat, nlon);
		})
		.sort((a, b) => a - b);
	const vertexB = edgeB.map((_, i) => circMid(edgeB[i], edgeB[(i + 1) % edgeB.length]));
	const centers = [...edgeB, ...vertexB].sort((a, b) => a - b);
	_binCache.set(h3Index, centers);
	return centers;
}

// Windrose data is stored at r10 (km_h3_agg_by_dir) and r12 (km_h3_agg);
// coarser cells have no per-direction rollup.
export function dirResolution(h3Index: string): 10 | 12 | null {
	const r = getResolution(h3Index);
	return r === 10 || r === 12 ? r : null;
}

export function windrosePetals(bins: DirBin[], centers: number[]): Petal[] {
	if (centers.length === 0) return [];
	const n = centers.length;
	// Petal i spans the circular midpoints to its neighboring centers.
	const bounds = centers.map((c, i) => circMid(c, centers[(i + 1) % n]));
	const spanFrom = (i: number) => bounds[(i - 1 + n) % n];
	const width = (i: number) => (((bounds[i] - spanFrom(i)) % 360) + 360) % 360;

	const norm = bins.map((b) => (b.t > 0 ? (b.t * 30) / Math.max(width(b.direction_bin), 1) : 0));
	const maxNorm = Math.max(...norm, 0);
	return bins.map((b, idx) => ({
		startAngle: spanFrom(b.direction_bin),
		endAngle: bounds[b.direction_bin],
		// sqrt: a petal is a wedge, so area ∝ radius² — sqrt keeps AREA
		// proportional to dwell instead of exaggerating the leader.
		radius: maxNorm > 0 ? Math.sqrt(norm[idx] / maxNorm) : 0,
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
