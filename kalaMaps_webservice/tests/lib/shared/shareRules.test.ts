import { describe, expect, it } from 'vitest';
import { inCircles, isLiveWindow, parseShows, visibleWindow } from '../../../src/lib/shared/shareRules';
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

type Row = ReturnType<typeof fix> & { accuracy?: number };

/** The rows a read asks for: of the window, before it or after it. */
const query = (rows: Row[]) => async (sql: string, params: unknown[]) => {
	const [a, b] = params.slice(2).map((p) => Date.parse(p as string));
	const asked = rows.filter((p) =>
		/fixtime < \$3/.test(sql)
			? p.ts < a
			: /fixtime > \$3/.test(sql)
				? p.ts > a
				: p.ts >= a && p.ts <= b
	);
	return { rows: /DESC/.test(sql) ? asked.reverse() : asked };
};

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

describe('nothing near a hidden end is sent', () => {
	const home = fix(0, 0);
	/** Fixes 10 s apart from T0 + `first`, at these distances north in steps of 111 m. */
	const along = (north: number[], first = 0, speed = 3) =>
		north.map((n, i) => fix(first + i, n, speed) as Row);
	const away = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

	async function sent(rows: Row[], live = true, until = to) {
		const seen = await visibleWindow(query(rows), 's', 1, from, until, live);
		return rows.filter(
			(p) =>
				seen.from !== null &&
				p.ts >= +seen.from &&
				p.ts <= +(seen.to ?? until) &&
				!inCircles(p, seen.around)
		);
	}
	const hidesHome = (shown: Row[]) => {
		expect(shown.length).toBeGreaterThan(0);
		for (const p of shown) expect(metres(home, p)).toBeGreaterThan(150);
	};

	it('after one bad position and the way back', async () => {
		hidesHome(await sent(along([0, 0, 4, 0, 0, 0, ...away])));
	});

	it('after a drift to 170 m and back', async () => {
		hidesHome(await sent(along([0, 0, 1.5, 0, 1.5, 0, 0, ...away])));
	});

	it('when the first fix of the window is bad and the real start lies before it', async () => {
		hidesHome(await sent([...along([0], -1), ...along([4.5, 0, 0, ...away])]));
	});

	it('does not take an inaccurate fix for an end or for a way out', async () => {
		const rough = (p: Row) => ({ ...p, accuracy: 800 });
		const first = along([4, 0, 0, ...away]);
		first[0] = rough(first[0]);
		const between = along([0, 0, 4, 0, 0, ...away]);
		between[2] = rough(between[2]);
		for (const rows of [first, between])
			hidesHome((await sent(rows)).filter((p) => !p.accuracy));
		// Without a figure, or with 0, a fix counts.
		const zero = along([0, 0, 1, 2, 3, ...away]).map((p) => ({ ...p, accuracy: 0 }));
		expect((await sent(zero)).length).toBeGreaterThan(0);
	});

	it('when a round trip passes the start in the middle', async () => {
		const north = [0, ...away, ...[...away].reverse(), 0, ...away.map((n) => -n)];
		const rows = along(north, 0, 40);
		const shown = await sent(rows, false);
		hidesHome(shown);
		for (const p of shown) expect(metres(rows[rows.length - 1], p)).toBeGreaterThan(150);
		expect(shown.some((p) => p.lat > 10) && shown.some((p) => p.lat < 10)).toBe(true);
	});

	it('takes the fix after a finished window for its end too', async () => {
		// The last fix of the window is bad; the device is seen at its real end after it.
		const window = along([0, ...away, ...away.map((n) => n + 10), 26], 0, 40);
		const after = along([20], window.length, 0);
		const end = new Date(window[window.length - 1].ts);
		const seen = await visibleWindow(query([...window, ...after]), 's', 1, from, end, false);
		expect(inCircles(after[0], seen.around)).toBe(true);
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
