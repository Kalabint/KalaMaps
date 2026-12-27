import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The socket lines of the table in docs/design/sharing.md: what a link's open
// socket still sends, and when it ends.
import {
	guardShareSocket,
	shareView,
	type GuardedLink,
	type ShareGuardDeps
} from '../../../src/lib/shared/shareGuard';
import { fakeShareRows } from './fakeShareDb';
import { areaOf, inCircles } from '../../../src/lib/shared/shareRules';
import { publishShareChange } from '../../../src/lib/shared/shareBus';
import { filterShareFrame } from '../../../src/lib/shared/relayFilter';
import { RECHECK_MS } from '../../../src/lib/shared/relayRecheck';

const T0 = Date.parse('2025-03-01T10:00:00Z');
const link = (over: Partial<GuardedLink> = {}): GuardedLink => ({
	deviceId: 3,
	serverId: 's',
	viewFrom: new Date(T0),
	viewTo: null,
	secretHash: null,
	shows: { name: false, speed: true, ends: true, to: null },
	endsAt: null,
	...over
});

/** Fixes 10 s and about 111 m apart, going north. */
const way = (n: number) =>
	Array.from({ length: n }, (_, i) => ({
		ts: T0 + i * 10_000,
		lat: 10 + i * 0.001,
		lng: 20,
		speed: 40
	}));

function socket() {
	const sent: string[] = [];
	const closed: number[] = [];
	const onClose: (() => void)[] = [];
	const ws = {
		readyState: 1,
		sent,
		closed,
		send: (f: string) => sent.push(f),
		close(code: number) {
			ws.readyState = 3;
			closed.push(code);
			onClose.forEach((f) => f());
		},
		on: (_: string, f: () => void) => onClose.push(f)
	};
	return ws;
}

let current: GuardedLink | null;
/** The next lookups: what each does instead of answering at once. */
let lookups: (() => Promise<void>)[];
let fixes: ReturnType<typeof way>;
const deps = (): ShareGuardDeps => ({
	reload: async () => {
		await lookups.shift()?.();
		return current;
	},
	unlocked: (hash) => hash === null,
	upstreamChanged: async () => false,
	// The device stood at its start before the window.
	query: async (sql, params) => ({
		rows: fakeShareRows([{ ...fixes[0], ts: T0 - 60_000 }, ...fixes], sql, params)
	})
});
/** The first of `fixes` outside the hidden area of the start. */
const leaves = () => fixes.find((p) => !inCircles(p, [areaOf(fixes[0])]))!.ts;

async function open(over: Partial<GuardedLink> = {}) {
	current = link(over);
	const ws = socket();
	const view = await shareView(current, deps().query);
	const guard = guardShareSocket(ws, current, view, deps());
	return { ws, view, ...guard };
}

beforeEach(() => {
	vi.useFakeTimers({ now: T0 + 60_000 });
	fixes = way(30);
	lookups = [];
});
afterEach(() => vi.useRealTimers());

describe('an open share socket', () => {
	it('closes 1008 at once when the link is ended, and sends nothing meanwhile', async () => {
		const s = await open();
		s.send('a');
		current = null;
		publishShareChange();
		s.send('b');
		await vi.advanceTimersByTimeAsync(0);
		s.send('c');
		expect(s.ws.sent).toEqual(['a']);
		expect(s.ws.closed).toEqual([1008]);
	});

	it('goes on after a change that leaves its link standing', async () => {
		const s = await open();
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		s.send('a');
		expect(s.ws.sent).toEqual(['a']);
		expect(s.ws.closed).toEqual([]);
	});

	it('closes at the link’s own end, not at the next re-check', async () => {
		const s = await open({ endsAt: new Date(T0 + 65_000) });
		current = null;
		await vi.advanceTimersByTimeAsync(5_300);
		expect(s.ws.closed).toEqual([1008]);
	});

	it.each([
		['an earlier end', new Date(T0 + 3_600_000)],
		['an end where there was none', null]
	])('closes on time after the link was given %s', async (_, before) => {
		const s = await open({ endsAt: before });
		current = link({ endsAt: new Date(T0 + 70_000) });
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		current = null;
		await vi.advanceTimersByTimeAsync(10_300);
		expect(s.ws.closed).toEqual([1008]);
	});

	it.each([
		['moved later', new Date(T0 + 3_600_000)],
		['taken away', null]
	])('does not look at the old end once that was %s', async (_, after) => {
		await open({ endsAt: new Date(T0 + 65_000) });
		current = link({ endsAt: after });
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		let looked = 0;
		lookups.push(async () => void looked++);
		await vi.advanceTimersByTimeAsync(8_000);
		expect(looked).toBe(0);
	});

	it('closes when a password is set on the link', async () => {
		const s = await open();
		current = link({ secretHash: 'scrypt:x' });
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		expect(s.ws.closed).toEqual([1008]);
	});
});

describe('the gate after a change', () => {
	it('opens again with the next check that goes through, when the first one failed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const s = await open();
		lookups.push(async () => {
			throw new Error('database away');
		});
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		s.send('a');
		expect(s.ws.sent).toEqual([]);
		await vi.advanceTimersByTimeAsync(RECHECK_MS);
		s.send('b');
		expect(s.ws.sent).toEqual(['b']);
		vi.restoreAllMocks();
	});

	it('stays shut until a check that began after the change', async () => {
		const s = await open();
		const release: (() => void)[] = [];
		const held = () => new Promise<void>((done) => release.push(done));
		lookups.push(held, held);
		publishShareChange();
		publishShareChange(); // while the first check runs
		release[0]();
		await vi.advanceTimersByTimeAsync(0);
		s.send('a');
		expect(s.ws.sent).toEqual([]);
		release[1]();
		await vi.advanceTimersByTimeAsync(0);
		s.send('b');
		expect(s.ws.sent).toEqual(['b']);
	});
});

describe('what a socket’s frames are cut to', () => {
	const frame = (ts: number) =>
		JSON.stringify({
			positions: [
				{ deviceId: 3, id: 9, fixTime: new Date(ts).toISOString(), latitude: 1, speed: 20 }
			],
			devices: [{ id: 3, name: 'x' }]
		});

	it('keeps speed, names and ids out of a link without them', async () => {
		const v = await shareView(
			link({ shows: { name: false, speed: false, ends: true, to: null } }),
			deps().query
		);
		const out = filterShareFrame(frame(T0 + 1000), 3, v.viewToMs, v.viewFromMs, v.speed)!;
		expect(out).not.toMatch(/speed|name|deviceId|"id"|devices/);
	});

	it('starts outside the area with the start hidden', async () => {
		const v = await shareView(
			link({ shows: { name: false, speed: true, ends: false, to: null } }),
			deps().query
		);
		expect(v.viewFromMs).toBe(leaves());
		expect(filterShareFrame(frame(fixes[1].ts), 3, v.viewToMs, v.viewFromMs)).toBeNull();
	});

	it('passes nothing from back at the hidden start', async () => {
		const v = await shareView(
			link({ shows: { name: false, speed: true, ends: false, to: null } }),
			deps().query
		);
		const at = (latitude: number) =>
			JSON.stringify({
				positions: [
					{ deviceId: 3, fixTime: new Date(T0 + 500_000).toISOString(), latitude, longitude: 20 }
				]
			});
		const cut = (raw: string) =>
			filterShareFrame(raw, 3, v.viewToMs, v.viewFromMs, v.speed, v.around);
		expect(cut(at(10.001))).toBeNull();
		expect(cut(at(10.02))).not.toBeNull();
	});

	it('passes nothing until the car has left, then passes it', async () => {
		fixes = way(2);
		const s = await open({ shows: { name: false, speed: true, ends: false, to: null } });
		expect(s.view.viewFromMs).toBe(Infinity);
		fixes = way(10);
		await vi.advanceTimersByTimeAsync(5_100);
		expect(s.view.viewFromMs).toBe(leaves());
	});

	it('passes nothing live of a finished window with the ends hidden', async () => {
		const v = await shareView(
			link({
				viewTo: new Date(T0 + 30_000),
				shows: { name: false, speed: true, ends: false, to: null }
			}),
			deps().query
		);
		expect(v.viewFromMs).toBe(Infinity);
	});

	it('keeps an ordinary window’s own bounds', async () => {
		const v = await shareView(link({ viewTo: new Date(T0 + 90_000) }), deps().query);
		expect([v.viewFromMs, v.viewToMs]).toEqual([T0, T0 + 90_000]);
	});
});
