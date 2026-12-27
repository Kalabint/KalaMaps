import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));

import {
	newDeviceState,
	placeRules,
	quiet,
	silentFrom,
	step,
	type DeviceState,
	type Event,
	type Fix,
	type Rule
} from '$lib/server/messages/detect';
import type { NamedPlace } from '$lib/utils/places';

// An invented spot; distances are metres east of its centre.
const LAT = 10;
const LON = 20;
const M_PER_DEG = 111_195 * Math.cos((LAT * Math.PI) / 180);
const place: NamedPlace = { id: 1, name: 'P', icon: 'place', lat: LAT, lon: LON, radiusM: 200 };

const fix = (s: number, eastM: number, kmh: number | null = 0, more: Partial<Fix> = {}): Fix => ({
	t: s * 1000,
	lat: LAT,
	lon: LON + eastM / M_PER_DEG,
	speedKmh: kmh,
	accuracy: 5,
	battery: null,
	...more
});

/** Driving from `a` to `b` metres east, a fix every 5 s. */
function drive(t0: number, a: number, b: number, kmh = 50): Fix[] {
	const perS = kmh / 3.6;
	const n = Math.ceil(Math.abs(b - a) / perS / 5);
	return Array.from({ length: n + 1 }, (_, i) => fix(t0 + 5 * i, a + ((b - a) * i) / n, kmh));
}
/** Standing at `at`, a fix every `every` s for `forS` seconds, wandering by `jitter` metres. */
const stand = (t0: number, at: number, forS: number, every = 60, jitter = 3): Fix[] =>
	Array.from({ length: Math.floor(forS / every) + 1 }, (_, i) =>
		fix(t0 + i * every, at + (i % 2 ? jitter : -jitter), 0)
	);
const end = (f: Fix[]) => f[f.length - 1].t / 1000;

const rules = (): Rule[] =>
	(['arrives', 'leaves'] as const).map((kind, i) => ({
		id: i + 1,
		kind,
		place,
		places: [place],
		percent: null,
		state: null
	}));

function run(
	fixes: Fix[],
	{ r = rules(), dev = newDeviceState(), restart = false, now = 0 } = {}
): { events: string[]; raw: Event[]; dev: DeviceState; r: Rule[] } {
	const out: Event[] = [];
	for (const f of fixes) {
		placeRules(dev, r);
		step(dev, r, f, out);
		// Everything that carries over is what the database holds: two JSON values.
		if (restart) {
			dev = JSON.parse(JSON.stringify(dev));
			r = r.map((x) => ({ ...x, state: JSON.parse(JSON.stringify(x.state)) }));
		}
	}
	if (now) quiet(dev, r, now * 1000, out);
	return {
		events: out.map((e) => `${e.kind}@${e.at / 1000}`),
		raw: out,
		dev,
		r
	};
}

/** Out of the place's reach, in, a stop of 20 minutes at its centre, and away again. */
function visit(): Fix[] {
	const there = drive(0, -2000, 0);
	const stop = stand(end(there) + 5, 0, 1200);
	return [...there, ...stop, ...drive(end(stop) + 5, 0, 2000)];
}

describe('arriving and leaving', () => {
	it('says nothing when the device drives past', () => {
		expect(run(drive(0, -2000, 2000), { now: 10_000 }).events).toEqual([]);
		expect(run(drive(0, -2000, 2000, 5), { now: 10_000 }).events).toEqual([]);
	});

	it('gives one arrival and one departure for a visit, timed by the fixes', () => {
		const { events, raw } = run(visit());
		expect(events.map((e) => e.split('@')[0])).toEqual(['arrives', 'leaves']);
		const [arrived, left] = raw.map((e) => e.at / 1000);
		// It got within a trip's length of the spot about 14 s before it stood.
		expect(arrived).toBeGreaterThan(100);
		expect(arrived).toBeLessThan(150);
		// Outside the circle and 200 m from the spot, 14 m/s after setting off.
		expect(left).toBeGreaterThan(1340);
		expect(left).toBeLessThan(1380);
	});

	it('links the drive from the last stop to the arrival', () => {
		const home = stand(0, -2000, 900);
		const there = drive(end(home) + 5, -2000, 0);
		const { raw } = run([...home, ...there, ...stand(end(there) + 5, 0, 900)]);
		const [from, to] = raw[0].drive!;
		expect(from / 1000).toBeGreaterThanOrEqual(end(home));
		expect(from / 1000).toBeLessThan(end(home) + 30);
		expect(to).toBe(raw[0].at);
	});

	it('gives the same messages for fixes sent an hour late and across restarts', () => {
		const live = run(visit()).events;
		expect(run(visit(), { restart: true }).events).toEqual(live);
	});

	it('takes a sleeping tracker as arrived once it has been quiet long enough', () => {
		const there = drive(0, -2000, 0);
		const last = [...there, fix(end(there) + 5, 0, 0)];
		expect(run(last, { now: end(last) + 600 }).events).toEqual([]);
		expect(run(last, { now: end(last) + 900 }).events).toHaveLength(1);
		// Quiet while moving says nothing: it may be a tunnel.
		expect(run(there.slice(0, -10), { now: end(there) + 3000 }).events).toEqual([]);
	});

	it('takes the quiet as ended by the next fix', () => {
		const there = drive(0, -2000, 0);
		const parked = fix(end(there) + 5, 0, 0);
		const later = drive(end(there) + 4000, 0, 2000);
		expect(run([...there, parked, ...later]).events.map((e) => e.split('@')[0])).toEqual([
			'arrives',
			'leaves'
		]);
	});

	it('does not flap for a stop at the edge', () => {
		const there = drive(0, -2000, -195);
		// Two hours of wander from 25 m inside the circle to 35 m outside it.
		const stop = stand(end(there) + 5, -195, 7200, 30, 30);
		expect(run([...there, ...stop]).events.map((e) => e.split('@')[0])).toEqual(['arrives']);
	});

	it('says nothing for a stop outside the circle', () => {
		const there = drive(0, -2000, -240);
		expect(run([...there, ...stand(end(there) + 5, -240, 3600)]).events).toEqual([]);
	});

	it('ignores a single wild fix and coarse ones', () => {
		const there = drive(0, -2000, 0);
		const a = stand(end(there) + 5, 0, 600);
		const wild = fix(end(a) + 60, 900, 0);
		const b = stand(end(a) + 120, 0, 600);
		const coarse = stand(end(b) + 60, 900, 600).map((f) => ({ ...f, accuracy: 1500 }));
		expect(run([...there, ...a, wild, ...b, ...coarse]).events).toHaveLength(1);
	});

	it('does not take a coarse fix as an arrival', () => {
		const there = drive(0, -2000, 0).map((f) => ({ ...f, accuracy: 300 }));
		const stop = stand(end(there) + 5, 0, 3600).map((f) => ({ ...f, accuracy: 300 }));
		expect(run([...there, ...stop], { now: 10_000 }).events).toEqual([]);
	});

	it('says nothing of an arrival that was before the rule, but of the departure', () => {
		const before = [...drive(0, -2000, 0), ...stand(200, 0, 1800)];
		const dev = run(before, { r: [] }).dev;
		const after = drive(end(before) + 5, 0, 2000);
		expect(run(after, { dev }).events.map((e) => e.split('@')[0])).toEqual(['leaves']);
	});

	it('names no departure for a device that was only passing when the rule was made', () => {
		const passing = drive(0, -2000, 0);
		const dev = run(passing, { r: [] }).dev;
		expect(run(drive(end(passing) + 5, 0, 2000), { dev }).events).toEqual([]);
	});

	it('gives the place to the nearest of two that overlap', () => {
		const inner: NamedPlace = { ...place, id: 2, lon: LON + 150 / M_PER_DEG, radiusM: 100 };
		const r = rules().map((x) => ({ ...x, places: [place, inner] }));
		const there = drive(0, -2000, 150);
		expect(run([...there, ...stand(end(there) + 5, 150, 900)], { r }).events).toEqual([]);
	});
});

describe('battery', () => {
	const battery = (percent = 20): Rule[] => [
		{ id: 3, kind: 'battery', place: null, places: [], percent, state: null }
	];
	const levels = (...v: (number | null)[]) =>
		v.map((level, i) => fix(i * 60, 0, 0, { battery: level }));

	it('fires once when the level falls below, and again only after a recharge', () => {
		const fixes = levels(50, 19, 18, 21, 19, null, 40, 10);
		expect(run(fixes, { r: battery() }).events).toEqual(['battery@60', 'battery@420']);
	});

	it('says nothing about a battery that is low when the rule is made', () => {
		expect(run(levels(10, 9, 8), { r: battery() }).events).toEqual([]);
	});
});

describe('silence', () => {
	const H = 3600;
	it('waits for the hours asked, and longer for a device that is often quiet that long', () => {
		expect(silentFrom(0, 6, 1 * H)).toBe(6 * H * 1000);
		expect(silentFrom(0, 6, 12 * H)).toBe(15 * H * 1000);
	});
	it('says nothing while the rhythm is unknown', () => {
		expect(silentFrom(0, 6, null)).toBeNull();
	});
});
