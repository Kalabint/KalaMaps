// Pure transforms for the route-analysis heatmap: /api/route-stats responses
// → a row-major grid of 0..1 intensities ready for colormapping. No DOM/canvas
// here — the page owns the drawing, this owns the math (unit-tested).

/** One matched position of a mode=speed response (unmatched positions are absent). */
export interface SpeedPositionRow {
	pos: number;
	cum_km: number;
	n: number;
	t: number;
	/** 96 monotone CDF values, one per probe-speed edge. */
	cdf: number[];
	/** Read from the ring-1 neighbours: the cell alone is under the floor. */
	pooled?: boolean;
	/** Read from the requested hour of day (route-stats `hour_fallback`). */
	hour?: boolean;
	/** Signed-acceleration CDF at the response's `accel_edges` (route-stats `accel`); null with no digest. */
	acdf?: number[] | null;
	/** Σ v·Δt (route-stats `accel`): sum_speed / t is the time-weighted mean speed, km/h. */
	sum_speed?: number;
}

/** One matched position of a mode=fold response. */
export interface FoldPositionRow {
	pos: number;
	cum_km: number;
	w: number;
	/** Sparse { "binIdx": weight } over the fold's n_bins (hour 240 × 15 s, day 96 × 15 min, week 168 × 1 h). */
	bins: Record<string, number>;
}

export interface Grid {
	/** Row-major intensities in [0, 1]; row 0 = value-axis 0 (chart bottom). */
	values: Float32Array;
	nCols: number;
	nRows: number;
}

/** Cap on chart columns; fewer positions than this → one column per position. */
export const MAX_COLUMNS = 600;
/** A column with no position within (routeKm / nCols) × this stays background. */
export const GAP_FACTOR = 1.5;

export function columnCount(nPositions: number, cap = MAX_COLUMNS): number {
	return Math.max(1, Math.min(cap, nPositions));
}

/**
 * CDF → per-bucket masses with the Jensen flow correction:
 *   m_k = (cdf[k+1] − cdf[k]) · max(s_k, 1),  s_k = (edges[k] + edges[k+1]) / 2.
 * The CDFs are time-sampled, which over-represents slow traffic (a jam
 * occupies a cell far longer per vehicle); weighting each bucket by its speed
 * converts occupancy to flow. The floor of 1 keeps the standing bucket visible.
 */
export function speedBucketMasses(cdf: number[], edges: number[]): Float64Array {
	const n = edges.length - 1;
	const out = new Float64Array(n);
	for (let k = 0; k < n; k++) {
		const mid = (edges[k] + edges[k + 1]) / 2;
		out[k] = (cdf[k + 1] - cdf[k]) * Math.max(mid, 1);
	}
	return out;
}

/** Sparse { "binIdx": weight } → dense length-nBins array (out-of-range keys dropped). */
export function foldBinWeights(bins: Record<string, number>, nBins: number): Float64Array {
	const out = new Float64Array(nBins);
	for (const [key, w] of Object.entries(bins)) {
		const i = Number(key);
		if (Number.isInteger(i) && i >= 0 && i < nBins) out[i] = w;
	}
	return out;
}

/** Normalize in place to unit max (all-zero columns stay zero, i.e. background). */
export function normalizeToUnitMax(col: Float64Array): Float64Array {
	let max = 0;
	for (let i = 0; i < col.length; i++) if (col[i] > max) max = col[i];
	if (max > 0) for (let i = 0; i < col.length; i++) col[i] /= max;
	return col;
}

/**
 * Map chart columns onto positions by nearest cum_km (cumKm must be sorted
 * ascending — the API sorts by pos). Column centers sit at
 * (c + 0.5) / nCols · routeKm; a column with no position within maxGapKm gets
 * −1 → drawn as background, so data gaps stay honest instead of smearing.
 */
export function mapColumnsToPositions(
	cumKm: number[],
	routeKm: number,
	nCols: number,
	maxGapKm: number
): Int32Array {
	const out = new Int32Array(nCols);
	if (cumKm.length === 0) {
		out.fill(-1);
		return out;
	}
	let j = 0;
	for (let c = 0; c < nCols; c++) {
		const cx = ((c + 0.5) / nCols) * routeKm;
		while (j + 1 < cumKm.length && Math.abs(cumKm[j + 1] - cx) <= Math.abs(cumKm[j] - cx)) j++;
		out[c] = Math.abs(cumKm[j] - cx) <= maxGapKm ? j : -1;
	}
	return out;
}

function buildGrid(
	cumKm: number[],
	nRows: number,
	routeKm: number,
	columnFor: (posIdx: number) => Float64Array,
	nCols = columnCount(cumKm.length)
): Grid {
	const values = new Float32Array(nRows * nCols);
	if (cumKm.length === 0 || routeKm <= 0) return { values, nCols, nRows };
	const maxGapKm = (routeKm / nCols) * GAP_FACTOR;
	const colToPos = mapColumnsToPositions(cumKm, routeKm, nCols, maxGapKm);
	// Several columns can share one position — compute each position once.
	const memo = new Map<number, Float64Array>();
	for (let c = 0; c < nCols; c++) {
		const p = colToPos[c];
		if (p < 0) continue;
		let col = memo.get(p);
		if (!col) {
			col = columnFor(p);
			memo.set(p, col);
		}
		for (let r = 0; r < nRows; r++) values[r * nCols + c] = col[r];
	}
	return { values, nCols, nRows };
}

/**
 * Mask-aware separable gaussian smoothing (the prototype blurred its grid with
 * σ = 0.5 speed buckets × 1.0 distance columns before rendering; this port adds
 * the mask the prototype didn't need): a column with no mass at all — a data gap —
 * neither donates nor receives, so gaps stay honest instead of smearing. The
 * kernel is renormalized over the surviving taps, so mass doesn't fade at gap
 * edges. Folds have their own toggle: 15 s bins are the resolution a bin sweep
 * chose, and blurring the minute axis softens the Takt peaks. wrapRows makes the
 * value axis circular, for a clock face.
 */
export function gaussianSmoothMasked(
	grid: Grid,
	sigmaRow: number,
	sigmaCol: number,
	wrapRows = false
): Grid {
	const { nCols, nRows } = grid;
	const kernel = (sigma: number): Float64Array => {
		const radius = Math.max(1, Math.ceil(3 * sigma));
		const k = new Float64Array(2 * radius + 1);
		for (let i = -radius; i <= radius; i++)
			k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
		return k;
	};
	const colHasData = new Uint8Array(nCols);
	for (let c = 0; c < nCols; c++) {
		for (let r = 0; r < nRows; r++) {
			if (grid.values[r * nCols + c] > 0) {
				colHasData[c] = 1;
				break;
			}
		}
	}
	// Pass 1: along the distance axis, gap-masked, kernel renormalized per tap set.
	const kc = kernel(sigmaCol);
	const rc = (kc.length - 1) / 2;
	const mid = new Float32Array(nCols * nRows);
	for (let c = 0; c < nCols; c++) {
		if (!colHasData[c]) continue;
		for (let r = 0; r < nRows; r++) {
			let acc = 0;
			let wsum = 0;
			for (let i = -rc; i <= rc; i++) {
				const cc = c + i;
				if (cc < 0 || cc >= nCols || !colHasData[cc]) continue;
				const w = kc[i + rc];
				acc += w * grid.values[r * nCols + cc];
				wsum += w;
			}
			mid[r * nCols + c] = wsum > 0 ? acc / wsum : 0;
		}
	}
	// Pass 2: along the value axis within each column (no mask needed vertically),
	// then restore full color range with a per-column unit-max renormalize.
	const kr = kernel(sigmaRow);
	const rr = (kr.length - 1) / 2;
	const out = new Float32Array(nCols * nRows);
	for (let c = 0; c < nCols; c++) {
		if (!colHasData[c]) continue;
		let max = 0;
		for (let r = 0; r < nRows; r++) {
			let acc = 0;
			let wsum = 0;
			for (let i = -rr; i <= rr; i++) {
				let rrow = r + i;
				if (wrapRows) rrow = (rrow + nRows) % nRows;
				else if (rrow < 0 || rrow >= nRows) continue;
				const w = kr[i + rr];
				acc += w * mid[rrow * nCols + c];
				wsum += w;
			}
			const v = wsum > 0 ? acc / wsum : 0;
			out[r * nCols + c] = v;
			if (v > max) max = v;
		}
		if (max > 0) for (let r = 0; r < nRows; r++) out[r * nCols + c] /= max;
	}
	return { values: out, nCols, nRows };
}

/** mode=speed response → grid: x = cum_km, y = speed bucket (row 0 = 0 km/h). */
export function buildSpeedGrid(
	positions: SpeedPositionRow[],
	edges: number[],
	routeKm: number
): Grid {
	return buildGrid(
		positions.map((p) => p.cum_km),
		edges.length - 1,
		routeKm,
		(i) => normalizeToUnitMax(speedBucketMasses(positions[i].cdf, edges))
	);
}

/** mode=fold response → grid: x = cum_km, y = 15 s minute-of-hour bin (row 0 = :00). */
export function buildFoldGrid(
	positions: FoldPositionRow[],
	nBins: number,
	routeKm: number,
	nCols?: number
): Grid {
	return buildGrid(
		positions.map((p) => p.cum_km),
		nBins,
		routeKm,
		(i) => normalizeToUnitMax(foldBinWeights(positions[i].bins, nBins)),
		nCols
	);
}

/** Left edge of a hover tip of width tw centred on pointer x, kept inside [0, W]. */
export function tipLeft(x: number, tw: number, W: number): number {
	return Math.max(0, Math.min(W - tw, x - tw / 2));
}

/**
 * An instant on a fold's y axis, binned the way bp_route_stats.FOLDS bins it:
 * minutes of the UTC-epoch hour (hour), local hours (day), local days from
 * Monday 00:00 (week).
 */
export function foldAt(t: number, kind: 'hour' | 'day' | 'week'): number {
	if (kind === 'hour') return ((t / 1000) % 3600) / 60;
	const d = new Date(t);
	const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
	return kind === 'day' ? h : ((d.getDay() + 6) % 7) + h / 24;
}
