import { describe, it, expect } from 'vitest';
import {
	APART_PX,
	MAX_CHEVRONS,
	SPACING_PX,
	trackChevrons,
	type Chevron
} from '$lib/utils/trackChevrons';
import { buildTrackSegments } from '$lib/utils/follow/pathClick';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

// Invented places, on the equator where mercator is square.
const ZOOM = 15;
const SIZE = 512 * 2 ** ZOOM;
const DEG = 360 / SIZE; // one world px
const px = (c: Chevron) => [c.position[0] / DEG, c.position[1] / DEG];
const fix = (x: number, y: number, t: number, speed = 50): TrackPoint => ({
	ts: t * 1000,
	lng: x * DEG,
	lat: y * DEG,
	speed,
	course: 0,
	alt: 0
});
/** Fixes every `step` px along the corners given. */
function drive(corners: [number, number][], step = 7): TrackPoint[] {
	const out: TrackPoint[] = [];
	for (let c = 1; c < corners.length; c++) {
		const [ax, ay] = corners[c - 1];
		const [bx, by] = corners[c];
		const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
		for (let i = c === 1 ? 0 : 1; i <= n; i++)
			out.push(fix(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, out.length));
	}
	return out;
}
const chevrons = (p: TrackPoint[], zoom = ZOOM) => trackChevrons(buildTrackSegments(p), zoom);
const gaps = (list: Chevron[]) =>
	list
		.slice(1)
		.map((c, i) => Math.hypot(px(c)[0] - px(list[i])[0], px(c)[1] - px(list[i])[1]));

describe('trackChevrons', () => {
	it('spaces them evenly and points them the way driven', () => {
		const east = chevrons(
			drive([
				[0, 0],
				[900, 0]
			])
		);
		expect(east).toHaveLength(10);
		for (const g of gaps(east)) expect(g).toBeCloseTo(SPACING_PX, 0);
		for (const c of east) expect(c.angle).toBeCloseTo(0, 3);
		const north = chevrons(
			drive([
				[0, 0],
				[0, 900]
			])
		);
		for (const c of north) expect(c.angle).toBeCloseTo(90, 3);
		const west = chevrons(
			drive([
				[900, 0],
				[0, 0]
			])
		);
		expect(Math.abs(west[0].angle)).toBeCloseTo(180, 3);
	});

	it('is the same across one zoom step and denser on the ground a step further in', () => {
		const p = drive([
			[0, 0],
			[900, 0]
		]);
		expect(chevrons(p, 14.6)).toEqual(chevrons(p, 15.4));
		expect(chevrons(p, 16)).toHaveLength(20);
	});

	it('reads the heading over a stretch, not from one jittery pair of fixes', () => {
		const p = drive(
			[
				[0, 0],
				[900, 0]
			],
			3
		).map((q, i) => ({ ...q, lat: (i % 2) * 1.5 * DEG }));
		for (const c of chevrons(p)) expect(Math.abs(c.angle)).toBeLessThan(12);
	});

	it('puts none on a standing device', () => {
		const stand = Array.from({ length: 400 }, (_, i) =>
			fix(((i * 7) % 11) - 5, ((i * 5) % 13) - 6, i, 0)
		);
		expect(chevrons(stand)).toEqual([]);
	});

	it('puts none across a gap the page does not draw', () => {
		const p = drive([
			[0, 0],
			[200, 0]
		]);
		const after = drive([
			[1200, 0],
			[1400, 0]
		]).map((q) => ({ ...q, ts: q.ts + 1e6 }));
		const all = [...p, ...after];
		const list = trackChevrons(buildTrackSegments(all, 500 * DEG), ZOOM);
		expect(list.length).toBeGreaterThan(2);
		for (const c of list) expect(px(c)[0] > 200 && px(c)[0] < 1200).toBe(false);
	});

	it('keeps them apart where the road doubles back', () => {
		const p = drive(
			[
				[0, 0],
				[600, 0],
				[600, 8],
				[0, 8]
			],
			4
		);
		const list = chevrons(p);
		for (let i = 0; i < list.length; i++)
			for (let j = i + 1; j < list.length; j++) {
				const [a, b] = [px(list[i]), px(list[j])];
				expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThanOrEqual(APART_PX - 0.01);
			}
	});

	it('caps a very long drive by widening the spacing', () => {
		const p = drive(
			[
				[0, 0],
				[SPACING_PX * MAX_CHEVRONS * 1.5, 0]
			],
			500
		);
		const list = chevrons(p);
		expect(list.length).toBeLessThanOrEqual(MAX_CHEVRONS);
		expect(gaps(list.slice(0, 3))[0]).toBeCloseTo(2 * SPACING_PX, 0);
	});

	it('does not move them when detail arrives in part of an anchored line', () => {
		// A wavy road: the skeleton holds every tenth fix, the patch all of them.
		const fine = Array.from({ length: 601 }, (_, i) => fix(i * 4, 12 * Math.sin(i / 8), i));
		const base = fine.filter((_, i) => i % 10 === 0);
		const patched = fine.filter((q, i) => i % 10 === 0 || (i > 100 && i < 300));
		const at = (positions: TrackPoint[]) =>
			trackChevrons(buildTrackSegments(positions), ZOOM, { positions, base });
		const before = at(base);
		const after = at(patched);
		expect(after.length).toBe(before.length);
		// Past the patch every chevron is where it was.
		const past = (l: Chevron[]) => l.filter((c) => px(c)[0] > 1250);
		expect(past(after).length).toBeGreaterThan(10);
		past(after).forEach((c, i) => {
			expect(px(c)[0]).toBeCloseTo(px(past(before)[i])[0], 3);
		});
	});
});
