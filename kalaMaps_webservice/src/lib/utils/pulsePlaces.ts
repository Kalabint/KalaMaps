/**
 * Pulse places map maths: the drives from and to the places of
 * shared/foundPlaces, and the figures of its header. Pure.
 *
 * A drive is a stay that was left: it starts at that stay's place, at that local
 * hour, and goes to the place of the device's next stay. Halts under 5 minutes
 * are not among the stays (placeStays.ts), so a drive cut at a traffic light
 * counts once, to where it really went.
 */

import { cellArea } from 'h3-js';
import type { FoundPlace, PlaceStay } from '$lib/shared/foundPlaces';

/** Drives from or to an unnamed spot before it gets a circle. */
const SPOT_MIN_ENDS = 2;

/** A place with a circle on the card. */
export interface CardPlace {
	p: FoundPlace;
	/** Drives leaving here per local hour, those of W. */
	w: number[];
	/** The same for those of B. */
	b: number[];
	/** Drives leaving here, W and B together. */
	from: number;
	/** Drives from here and to here: the circle's size. */
	ends: number;
	/** Destinations among the listed places: [index in this list, drives]. */
	to: [number, number][];
	/** Drives leaving here to anywhere else, or to a place nobody knows. */
	other: number;
}

interface Drive {
	from: FoundPlace;
	/** Null: no record of where it went. */
	to: FoundPlace | null;
	inW: boolean;
	hour: number;
}

/** The drives that left in [b[0], w[1]), from the stays of one device. */
function drivesOf(
	found: readonly FoundPlace[],
	w: readonly [number, number],
	b: readonly [number, number],
	localHour: (t: number) => number
): Drive[] {
	const at = (s: PlaceStay) => s.arrived ?? s.left!;
	const stays = found
		.flatMap((p) => p.stays.map((s) => ({ p, s })))
		.sort((x, y) => at(x.s) - at(y.s));
	const out: Drive[] = [];
	stays.forEach(({ p, s }, i) => {
		const left = s.left;
		if (left === null) return;
		const inW = left >= w[0] && left < w[1];
		if (!inW && !(left >= b[0] && left < b[1])) return;
		const next = stays[i + 1];
		// Without an arrival the device was moved without a record.
		const there = next && next.s.arrived !== null && next.s.arrived >= left ? next.p : null;
		out.push({ from: p, to: there, inW, hour: localHour(left) });
	});
	return out;
}

/**
 * The places the card shows, never a dismissed one: a named one with a drive
 * from or to it in W or B, a spot with SPOT_MIN_ENDS. Not the places page's share
 * of time, which would drop the places often driven to for a short while. Most
 * drives from them first. `found` is findPlaces over one device's stays.
 */
export function cardPlaces(
	found: readonly FoundPlace[],
	w: readonly [number, number],
	b: readonly [number, number],
	localHour: (t: number) => number
): CardPlace[] {
	const drives = drivesOf(found, w, b, localHour);
	const from = new Map<FoundPlace, number>();
	const to = new Map<FoundPlace, number>();
	for (const d of drives) {
		from.set(d.from, (from.get(d.from) ?? 0) + 1);
		if (d.to) to.set(d.to, (to.get(d.to) ?? 0) + 1);
	}
	const endsOf = (p: FoundPlace) => (from.get(p) ?? 0) + (to.get(p) ?? 0);
	const shown = found
		.filter((p) => !p.dismissed && endsOf(p) >= (p.place ? 1 : SPOT_MIN_ENDS))
		.map((p): CardPlace => {
			const out = from.get(p) ?? 0;
			return {
				p,
				w: new Array<number>(24).fill(0),
				b: new Array<number>(24).fill(0),
				from: out,
				ends: endsOf(p),
				to: [],
				other: 0
			};
		})
		.sort((x, y) => y.from - x.from || y.ends - x.ends || (x.p.key < y.p.key ? -1 : 1));

	const index = new Map(shown.map((c, i) => [c.p, i]));
	const dest = shown.map(() => new Map<number, number>());
	for (const d of drives) {
		const i = index.get(d.from);
		if (i === undefined) continue;
		shown[i][d.inW ? 'w' : 'b'][d.hour]++;
		const j = d.to ? index.get(d.to) : undefined;
		if (j === undefined) shown[i].other++;
		else dest[i].set(j, (dest[i].get(j) ?? 0) + 1);
	}
	shown.forEach((c, i) => {
		c.to = [...dest[i]].sort((x, y) => y[1] - x[1] || x[0] - y[0]);
	});
	return shown;
}

/** The answer of /api/pulse/places: the ground new to the device. */
export interface PulseNewGround {
	/** Cells first logged inside the range, as hex H3 indexes (h3-js reads hex). */
	newCells: string[];
	/** Cells first logged in the equally long window before the range. */
	newPrev: number;
	/** Distinct cells ever logged, as of `today`. */
	totalEver: number;
}

/** Mean res-9 cell area, km2 (101,088 m2 measured for one cell); only for counts with no ids. */
export const RES9_KM2 = 0.105;

/** Area of the given res-9 cells in km2, each at its own latitude. */
export function newGroundKm2(ids: readonly string[]): number {
	let m2 = 0;
	for (const id of ids) m2 += cellArea(id, 'm2');
	return m2 / 1e6;
}

/** km2 with as many decimals as keep two significant figures below 10. */
const fmtKm2 = (v: number): string =>
	v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(0) : v.toFixed(1);

/** The places card's header: new ground, ground ever. */
export function placesHeader(newCells: readonly string[], totalEver: number): string {
	const fresh = newCells.length
		? `${fmtKm2(newGroundKm2(newCells))} km² new ground`
		: 'no new ground';
	// Average area: summing cellArea over every cell ever would be tens of thousands of calls.
	return `${fresh} · ${fmtKm2(totalEver * RES9_KM2)} km² ever`;
}
