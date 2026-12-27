import { describe, expect, it } from 'vitest';
import { isLiveWindow, parseShows, visibleWindow } from '../../../src/lib/shared/shareRules';
import { metresBetween } from '../../../src/lib/picture/track';

// Invented: a straight way north, one fix every 10 s, about 111 m apart.
const T0 = Date.parse('2025-03-01T10:00:00Z');
const fix = (i: number, northSteps = i, speed = 40) => ({
	ts: T0 + i * 10_000,
	lat: 10 + northSteps * 0.001,
	lng: 20,
	speed
});
const drive = Array.from({ length: 41 }, (_, i) => fix(i));
const from = new Date(T0);
const to = new Date(T0 + 3_600_000);

const query = (rows: ReturnType<typeof fix>[]) => async (sql: string) => ({
	rows: /DESC/.test(sql) ? [...rows].reverse() : rows
});

const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
	metresBetween({ ts: 0, speed: 0, ...a }, { ts: 0, speed: 0, ...b });

describe('visibleWindow with start and end hidden', () => {
	it('cuts 300 m of way from both ends of a drive', async () => {
		const seen = await visibleWindow(query(drive), 's', 1, from, to, false);
		const shown = drive.filter((p) => p.ts >= +seen.from! && p.ts <= +seen.to!);
		expect(metres(drive[0], shown[0])).toBeGreaterThanOrEqual(300);
		expect(metres(drive[40], shown[shown.length - 1])).toBeGreaterThanOrEqual(300);
		expect(seen.hidden.length).toBe(drive.length - shown.length);
	});

	it('cuts only the start of a live window: the car is the end', async () => {
		const seen = await visibleWindow(query(drive), 's', 1, from, to, true);
		expect(+seen.from!).toBe(drive[3].ts);
		expect(seen.to).toBeNull();
	});

	it('shows nothing of a live window until the car is 300 m away', async () => {
		const seen = await visibleWindow(query(drive.slice(0, 3)), 's', 1, from, to, true);
		expect(seen.from).toBeNull();
	});

	it('takes a standing tracker whose scatter adds up to 300 m for still at home', async () => {
		const scatter = Array.from({ length: 100 }, (_, i) => fix(i, (i % 2) * 0.5, 3));
		expect((await visibleWindow(query(scatter), 's', 1, from, to, true)).from).toBeNull();
		expect((await visibleWindow(query(scatter), 's', 1, from, to, false)).from).toBeNull();
	});
});

describe('parseShows', () => {
	it('gives a link made without switches what it has always shown', () => {
		expect(parseShows(null)).toEqual({ name: false, speed: true, ends: true, to: null });
	});

	it('keeps what was switched off', () => {
		expect(parseShows({ name: true, speed: false, ends: false, to: 4 })).toEqual({
			name: true,
			speed: false,
			ends: false,
			to: 4
		});
	});
});

describe('isLiveWindow', () => {
	it('is live without an end or before it', () => {
		expect(isLiveWindow(null, T0)).toBe(true);
		expect(isLiveWindow(new Date(T0 + 1), T0)).toBe(true);
		expect(isLiveWindow(new Date(T0), T0)).toBe(false);
	});
});
