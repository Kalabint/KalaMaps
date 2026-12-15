import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createAddressSearch,
	DEBOUNCE_MS,
	MIN_QUERY_CHARS,
	nominatimUrl,
	parsePlaces,
	placeBounds,
	queryKey,
	shortName
} from '$lib/utils/addressSearch';

/** One answer per request, released by the test: what is under test is WHEN a
 *  request goes out, so the answers are held until the test says so. */
interface Sent {
	url: string;
	answer: (json: unknown) => void;
	fail: () => void;
}
let sent: Sent[] = [];

function stubFetch() {
	sent = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(url: string) =>
				new Promise<Response>((resolve, reject) => {
					sent.push({
						url,
						answer: (json) => resolve(new Response(JSON.stringify(json))),
						fail: () => reject(new TypeError('Failed to fetch'))
					});
				})
		)
	);
}

/** Run the clock on, and the promises that hang off the timers it fires. */
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** One place with a box, as Nominatim's GeoJSON sends it. */
const feature = (displayName: string, bbox: unknown[] | null = [-0.2, 51.4, -0.1, 51.5]) => ({
	type: 'Feature',
	bbox,
	center: [-0.15, 51.45],
	geometry: { type: 'Point', coordinates: [-0.15, 51.45] },
	properties: { display_name: displayName }
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('nominatimUrl', () => {
	it('sends the text and the shape of the answer, and nothing else', () => {
		const url = new URL(nominatimUrl('10 downing street'));
		expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
		expect(url.searchParams.get('q')).toBe('10 downing street');
		expect(url.searchParams.get('format')).toBe('geojson');
		expect(Number(url.searchParams.get('limit'))).toBeGreaterThan(0);
		// No position, no viewport, no contact of anyone's: only what was typed.
		expect([...url.searchParams.keys()].sort()).toEqual(['format', 'limit', 'q']);
	});

	it('carries the text through unchanged, awkward characters and all', () => {
		expect(new URL(nominatimUrl('new & old=road')).searchParams.get('q')).toBe('new & old=road');
	});
});

describe('parsePlaces', () => {
	it('reads a feature down to its short name, box and centre', () => {
		const [place] = parsePlaces({
			type: 'FeatureCollection',
			features: [feature('10 Downing Street, Westminster, London, England, SW1A 2AA, United Kingdom')]
		});
		expect(place.name).toBe('10 Downing Street, Westminster');
		expect(place.fullName).toBe(
			'10 Downing Street, Westminster, London, England, SW1A 2AA, United Kingdom'
		);
		expect(place.box).toEqual([
			[-0.2, 51.4],
			[-0.1, 51.5]
		]);
		expect(place.centre).toEqual([-0.15, 51.45]);
	});

	it('keeps a feature with no box, and one with no centre', () => {
		const places = parsePlaces({
			features: [feature('Hyde Park, London', null), { properties: { display_name: 'Nowhere' } }]
		});
		expect(places).toHaveLength(2);
		expect(places[0].box).toBeNull();
		expect(places[0].centre).toEqual([-0.15, 51.45]);
		expect(places[1].box).toBeNull();
		expect(places[1].centre).toBeNull();
	});

	it('drops a feature with no name, and reads anything else as no places', () => {
		expect(parsePlaces({ features: [{ properties: {} }, null, 7] })).toEqual([]);
		expect(parsePlaces({ error: 'Unable to parse' })).toEqual([]);
		expect(parsePlaces(undefined)).toEqual([]);
	});

	it('drops a box or a centre that is not four and two finite numbers', () => {
		const [badBox, badCentre] = parsePlaces({
			features: [
				{ ...feature('x', null), bbox: [-0.2, 51.4, '-0.1', 51.5] },
				{ properties: { display_name: 'y' }, geometry: { type: 'Point', coordinates: [0, 'lat'] } }
			]
		});
		expect(badBox.box).toBeNull();
		expect(badCentre.centre).toBeNull();
	});
});

describe('shortName', () => {
	it('keeps the two leading parts and drops the rest', () => {
		expect(shortName('Eiffel Tower, Champ de Mars, Paris, France')).toBe(
			'Eiffel Tower, Champ de Mars'
		);
		expect(shortName('London')).toBe('London');
	});

	it('drops empty parts rather than leaving a dangling comma', () => {
		expect(shortName('  Oxford Street , , West End , London , UK ')).toBe('Oxford Street, West End');
	});
});

describe('queryKey', () => {
	it('makes one query of the spellings of it', () => {
		expect(queryKey('  London   UK ')).toBe(queryKey('london uk'));
		expect(queryKey('LONDON')).toBe('london');
	});
});

describe('placeBounds', () => {
	it('frames a place by its own box', () => {
		const [place] = parsePlaces({ features: [feature('x')] });
		expect(placeBounds(place)).toEqual(place.box);
	});

	it('falls back to a small box round the centre', () => {
		const [place] = parsePlaces({ features: [feature('x', null)] });
		const [[west, south], [east, north]] = placeBounds(place)!;
		expect(west).toBeCloseTo(-0.155, 6);
		expect(south).toBeCloseTo(51.445, 6);
		expect(east).toBeCloseTo(-0.145, 6);
		expect(north).toBeCloseTo(51.455, 6);
	});

	it('has nothing to frame when the place has neither box nor centre', () => {
		const [place] = parsePlaces({ features: [{ properties: { display_name: 'Nowhere' } }] });
		expect(placeBounds(place)).toBeNull();
	});
});

describe('createAddressSearch', () => {
	it('waits out the debounce before the request goes out', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		const asked = search('westminster');
		await tick(DEBOUNCE_MS - 1);
		expect(sent).toHaveLength(0);
		await tick(1);
		expect(sent).toHaveLength(1);
		sent[0].answer({ features: [feature('x')] });
		expect(await asked).toHaveLength(1);
	});

	it('sends nothing for a query too short to mean anything', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		expect(await search('a'.repeat(MIN_QUERY_CHARS - 1))).toEqual([]);
		await tick(DEBOUNCE_MS * 4);
		expect(sent).toHaveLength(0);
	});

	it('keeps to one request a second however fast the typing is', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		const first = search('westminster');
		await tick(DEBOUNCE_MS);
		expect(sent).toHaveLength(1);
		sent[0].answer({ features: [feature('a')] });
		await first;
		const second = search('eiffel');
		// The second settles its own debounce, but the first went out less than a
		// second ago: it waits out the gap instead of adding a second request.
		await tick(DEBOUNCE_MS);
		expect(sent).toHaveLength(1);
		await tick(1000 - DEBOUNCE_MS);
		expect(sent).toHaveLength(2);
		sent[1].answer({ features: [feature('b')] });
		expect(await second).toHaveLength(1);
	});

	it('answers a repeated query from memory without another request', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		const first = search('oxford street');
		await tick(DEBOUNCE_MS);
		sent[0].answer({ features: [feature('Oxford Street, West End')] });
		await first;
		expect(await search('  OXFORD   street ')).toHaveLength(1);
		await tick(DEBOUNCE_MS * 4);
		expect(sent).toHaveLength(1);
	});

	it('does not remember a failed request', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		const failed = search('piccadilly');
		await tick(DEBOUNCE_MS);
		sent[0].fail();
		await expect(failed).rejects.toThrow();
		const retry = search('piccadilly');
		await tick(DEBOUNCE_MS + 1000);
		expect(sent).toHaveLength(2);
		sent[1].answer({ features: [] });
		expect(await retry).toEqual([]);
	});

	it('answers a replaced call with none, and sends only the newest query', async () => {
		vi.useFakeTimers();
		stubFetch();
		const { search } = createAddressSearch();
		const stale = search('westminster');
		const fresh = search('westminster abbey');
		await tick(DEBOUNCE_MS);
		expect(sent).toHaveLength(1);
		expect(sent[0].url).toContain('westminster+abbey');
		expect(await stale).toEqual([]);
		sent[0].answer({ features: [feature('x')] });
		expect(await fresh).toHaveLength(1);
	});

	it('rejects when the answer is not ok, which is not the same as finding nothing', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('no', { status: 504 }))));
		const { search } = createAddressSearch();
		// Watched from before the clock runs: the request fails inside the tick, and
		// a rejection nobody is listening to yet is a warning Node does not forgive.
		const refused = expect(search('greenwich')).rejects.toThrow(/504/);
		await tick(DEBOUNCE_MS);
		await refused;
	});
});