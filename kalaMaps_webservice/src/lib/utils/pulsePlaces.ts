/**
 * Pulse places map maths: where trips start and end, which hours they leave at,
 * and where they go. Pure; the queries live in server/storage/pulsePlaces.ts.
 *
 * Places are clustered as the trip-ends card does, but over B's and W's trip
 * starts and ends (time order; the card's known places are B's alone), kept when
 * at least KNOWN_MIN_ENDS points fell in. A
 * trip's start and end each belong to the nearest known place within
 * PLACE_RADIUS_M, else "elsewhere". Departures and destinations count the trips
 * of W and B together; the hour strip keeps the two apart.
 */

import { cellArea } from 'h3-js';
import {
	KNOWN_MIN_ENDS,
	PLACE_RADIUS_M,
	buildShare,
	baselineThin,
	clusterPoints,
	haversineM,
	usualCells,
	type HourRow,
	type Place,
	type RoutineTrip
} from './pulseRoutine';

export interface PulsePlace {
	lon: number;
	lat: number;
	/** Trip starts and ends that fell in the place. */
	ends: number;
	/** Trips leaving here per local hour, trips starting in W. */
	w: number[];
	/** The same for trips starting in B. */
	b: number[];
	/** Destinations of the trips leaving here: [place index, trips]. */
	to: [number, number][];
	/** Trips leaving here that ended outside every known place. */
	elsewhere: number;
}

export interface PulseCell {
	/** H3 index in hex, as h3-js reads it; the rollup's bigint cells arrive as decimal strings. */
	id: string;
	share: number;
	visited: boolean;
}

export interface PulsePlaces {
	/** Known places, most ends first. */
	places: PulsePlace[];
	/** Usual cells; null when the baseline is thin. */
	cells: PulseCell[] | null;
	/** Cells whose first logged day for the device falls in the range; hex ids. */
	newCells: string[];
	/** Cells first logged in the equally long window before the range. */
	newPrev: number;
	/** Distinct cells ever logged. */
	totalEver: number;
}

/** What computePlaces knows from trips and hour rows; the new-ground fields come from their own query. */
export type PulsePlacesCore = Pick<PulsePlaces, 'places' | 'cells'>;

/** Mean res-9 cell area, km2 (101,088 m2 measured for one cell); only for counts with no ids. */
export const RES9_KM2 = 0.105;

export const round = (v: number, dp: number): number => {
	const f = 10 ** dp;
	return Math.round(v * f) / f;
};

/** Index of the nearest place within the radius, or -1. */
export function nearestPlace(
	places: readonly Place[],
	lon: number,
	lat: number,
	radiusM = PLACE_RADIUS_M
): number {
	let best = -1;
	let bestD = radiusM;
	places.forEach((p, i) => {
		const d = haversineM(p.lat, p.lon, lat, lon);
		if (d < bestD) {
			best = i;
			bestD = d;
		}
	});
	return best;
}

/**
 * `trips` cover [b[0], w[1]); W's are those starting from w[0] on. The hour rows
 * feed the usual cells under the same baseline-thin rule as the routine card.
 */
export function computePlaces(
	rows: HourRow[],
	trips: RoutineTrip[],
	w: [number, number],
	b: [number, number],
	localHour: (t: number) => number
): PulsePlacesCore {
	const ordered = [...trips].sort((x, y) => x.startedAt - y.startedAt);
	const pts: [number, number][] = [];
	for (const t of ordered) pts.push([t.startLon, t.startLat], [t.endLon, t.endLat]);
	const known = clusterPoints(pts)
		.filter((p) => p.ends >= KNOWN_MIN_ENDS)
		.sort((x, y) => y.ends - x.ends);

	const out: PulsePlace[] = known.map((p) => ({
		lon: round(p.lon, 5),
		lat: round(p.lat, 5),
		ends: p.ends,
		w: new Array<number>(24).fill(0),
		b: new Array<number>(24).fill(0),
		to: [],
		elsewhere: 0
	}));
	const dest = out.map(() => new Map<number, number>());

	for (const t of ordered) {
		const from = nearestPlace(known, t.startLon, t.startLat);
		if (from < 0) continue;
		const inW = t.startedAt >= w[0] && t.startedAt < w[1];
		const inB = t.startedAt >= b[0] && t.startedAt < b[1];
		if (!inW && !inB) continue;
		out[from][inW ? 'w' : 'b'][localHour(t.startedAt)]++;
		const to = nearestPlace(known, t.endLon, t.endLat);
		if (to < 0) out[from].elsewhere++;
		else dest[from].set(to, (dest[from].get(to) ?? 0) + 1);
	}
	out.forEach((p, i) => {
		p.to = [...dest[i]].sort((x, y) => y[1] - x[1] || x[0] - y[0]);
	});

	const bs = buildShare(rows, b[0], b[1]);
	const ws = buildShare(rows, w[0], w[1]);
	const cells = baselineThin(bs.hours) ? null : usualCells(bs.share, ws.share);
	return {
		places: out,
		cells:
			cells?.map((c) => ({
				id: BigInt(c.cell).toString(16),
				share: round(c.share, 4),
				visited: c.visited
			})) ?? null
	};
}

/** Area of the given res-9 cells in km2, each at its own latitude. */
export function newGroundKm2(ids: readonly string[]): number {
	let m2 = 0;
	for (const id of ids) m2 += cellArea(id, 'm2');
	return m2 / 1e6;
}

/** km2 with as many decimals as keep two significant figures below 10. */
const fmtKm2 = (v: number): string =>
	v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(0) : v.toFixed(1);

/** The places card's header: usual places visited, new ground, ground ever. */
export function placesHeader(
	cells: readonly PulseCell[] | null,
	newCells: readonly string[],
	totalEver: number
): string {
	const parts: string[] = [];
	if (cells) parts.push(`${cells.filter((c) => c.visited).length} / ${cells.length} usual places`);
	parts.push(
		newCells.length ? `${fmtKm2(newGroundKm2(newCells))} km² new ground` : 'no new ground'
	);
	// Average area: summing cellArea over every cell ever would be tens of thousands of calls.
	parts.push(`${fmtKm2(totalEver * RES9_KM2)} km² ever`);
	return parts.join(' · ');
}
