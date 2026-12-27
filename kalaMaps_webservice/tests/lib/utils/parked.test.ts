import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ParkedWatch, wayThereHref, type Parked } from '$lib/utils/parked';

const HOME = { latitude: 46.5, longitude: 7.5 };
const AWAY = { latitude: 46.51, longitude: 7.5 };
const parked: Parked = { since: 1000, lat: HOME.latitude, lon: HOME.longitude };
const flush = () => new Promise((r) => setTimeout(r));
const S = 1000;

let answer: Parked | null;
const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ parked: answer })));
let shown: (Parked | null)[];
const watch = () => new ParkedWatch('a1b2:7', (p) => shown.push(p));

beforeEach(() => {
	answer = parked;
	shown = [];
	fetchSpy.mockClear();
	vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => vi.unstubAllGlobals());

describe('ParkedWatch', () => {
	it('asks once as the card opens, not per fix while it stands', async () => {
		const w = watch();
		await w.ask();
		for (let t = 0; t < 100; t += 10) w.see(HOME, t * S);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy.mock.calls[0]).toContain('/api/devices/7/parked?server=a1b2');
		expect(shown).toEqual([parked]);
		// The standstill's own time comes round: nothing to ask, it is answered.
		w.see(HOME, 3600 * S);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it('withdraws the answer as it moves off, and asks once after it comes to rest', async () => {
		const w = watch();
		await w.ask();
		w.see(HOME, 0);
		w.see(AWAY, 10 * S);
		expect(shown.at(-1)).toBeNull();
		answer = { ...parked, lat: AWAY.latitude };
		w.see(AWAY, 300 * S);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		w.see(AWAY, 401 * S);
		w.see(AWAY, 402 * S);
		await flush();
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(shown.at(-1)).toEqual(answer);
	});

	it('drops an answer for a place the live position has left', async () => {
		const w = watch();
		w.see(AWAY, 0);
		await w.ask();
		expect(shown).toEqual([null]);
	});

	it('shows nothing when the request fails or the card has closed', async () => {
		fetchSpy.mockResolvedValueOnce(new Response('no', { status: 500 }));
		const w = watch();
		await w.ask();
		const late = w.ask();
		w.stop();
		await late;
		expect(shown).toEqual([]);
	});
});

describe('wayThereHref', () => {
	it('opens the map app of the phone, openstreetmap.org elsewhere', () => {
		expect(wayThereHref('Mozilla/5.0 (Linux; Android 16)', 46.5, 7.5)).toBe(
			'geo:46.500000,7.500000?q=46.500000,7.500000'
		);
		expect(wayThereHref('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)', 46.5, 7.5)).toContain(
			'https://maps.apple.com/?daddr=46.500000,7.500000'
		);
		expect(wayThereHref('Mozilla/5.0 (X11; Linux x86_64)', 46.5, 7.5)).toContain(
			'https://www.openstreetmap.org/directions?'
		);
	});
});
