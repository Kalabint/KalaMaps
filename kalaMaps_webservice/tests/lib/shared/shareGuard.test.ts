import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The socket lines of the table in docs/design/sharing.md: what a link's open
// socket still sends, and when it ends.
import {
	guardShareSocket,
	shareView,
	type GuardedLink,
	type ShareGuardDeps
} from '../../../src/lib/shared/shareGuard';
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
	shows: { name: false, speed: true, circle: true, to: null },
	around: [],
	endsAt: null,
	...over
});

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
const deps = (): ShareGuardDeps => ({
	reload: async () => {
		await lookups.shift()?.();
		return current;
	},
	unlocked: (hash) => hash === null,
	upstreamChanged: async () => false
});

async function open(over: Partial<GuardedLink> = {}) {
	current = link(over);
	const ws = socket();
	const view = shareView(current);
	const guard = guardShareSocket(ws, current, view, deps());
	return { ws, view, ...guard };
}

beforeEach(() => {
	vi.useFakeTimers({ now: T0 + 60_000 });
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
	const frame = (ts: number, latitude = 10) =>
		JSON.stringify({
			positions: [
				{
					deviceId: 3,
					id: 9,
					fixTime: new Date(ts).toISOString(),
					latitude,
					longitude: 20,
					speed: 20
				}
			],
			devices: [{ id: 3, name: 'x' }]
		});
	const cut = (v: ReturnType<typeof shareView>, raw: string) =>
		filterShareFrame(raw, 3, v.viewToMs, v.viewFromMs, v.speed, v.around);
	const circle = { lat: 10, lon: 20, radiusM: 300 };

	it('keeps speed, names and ids out of a link without them', () => {
		const v = shareView(link({ shows: { name: false, speed: false, circle: true, to: null } }));
		expect(cut(v, frame(T0 + 1000))).not.toMatch(/speed|name|deviceId|"id"|devices/);
	});

	it('passes nothing from inside the circle', () => {
		const v = shareView(link({ around: [circle] }));
		expect(cut(v, frame(T0 + 1000, 10.001))).toBeNull();
		expect(cut(v, frame(T0 + 1000, 10.02))).not.toBeNull();
	});

	it('takes up a circle set while the socket is open', async () => {
		const s = await open();
		current = link({ around: [circle] });
		publishShareChange();
		await vi.advanceTimersByTimeAsync(0);
		expect(s.view.around).toEqual([circle]);
	});

	it('keeps the window’s own bounds', () => {
		const v = shareView(link({ viewTo: new Date(T0 + 90_000) }));
		expect([v.viewFromMs, v.viewToMs]).toEqual([T0, T0 + 90_000]);
	});
});
