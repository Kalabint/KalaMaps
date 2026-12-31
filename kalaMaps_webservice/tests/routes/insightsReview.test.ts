// Stepping through the months of the review: the former answers stay, dimmed,
// until their successors are there, and the camera moves once per change.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import Review from '../../src/routes/(protected)/insights/review/+page.svelte';
import { get } from 'svelte/store';
import { openShare } from '../../src/lib/share/open';

const map = vi.hoisted(() => ({
	fitBounds: vi.fn(),
	setData: vi.fn(),
	setPaintProperty: vi.fn(),
	resize: [] as (() => void)[],
	moved: [] as ((e: { originalEvent?: unknown }) => void)[]
}));
vi.mock('maplibre-gl', () => ({
	setWorkerUrl: () => {},
	Map: class {
			// The mock of the map: a fit settles it.
			fitBounds = (...args: unknown[]) => {
				// eslint-disable-next-line no-restricted-syntax
				map.fitBounds(...args);
				map.moved.forEach((cb) => cb({}));
			};
			getZoom = () => 9;
			getCenter = () => ({ lat: 46 });
			getBounds = () => ({
				getWest: () => 8,
				getSouth: () => 46,
				getEast: () => 9,
				getNorth: () => 47
			});
			setPaintProperty = map.setPaintProperty;
			once = (_: string, cb: () => void) => queueMicrotask(cb);
			on = (kind: string, cb: (e?: unknown) => void) =>
				(kind === 'moveend' ? map.moved : map.resize).push(cb);
			off() {}
			addSource() {}
			addLayer() {}
			getLayer = () => true;
			getSource = () => ({ setData: map.setData });
			remove() {}
		},
}));
vi.mock('$lib/picture/basemap', () => ({
	FULL_CREDIT: '',
	quietMapStyle: () => Promise.resolve({})
}));
vi.mock('$lib/share/open', () => ({ openShare: vi.fn() }));
vi.mock('$lib/picture/record', () => ({ recordableType: () => 'video/mp4' }));
vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return {
		page: readable({
			url: new URL(
				'http://km.test/insights/review?period=' +
					[new Date(2025, 9, 1), new Date(2025, 9, 31, 23, 59, 59, 999)]
						.map((d) => d.toISOString())
						.join('/')
			),
			data: {}
		})
	};
});
vi.mock('$app/navigation', () => ({
	replaceState: vi.fn(),
	goto: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

const DISTANCE: Record<string, number> = { '2025-10': 111_000, '2025-09': 222_000 };

function figures(period: string, drives = 3) {
	const hours = { days: 1, s: Array(24).fill(0) };
	return {
		period: `${period}-01/${period}-28`,
		tz: 'UTC',
		from: `${period}-01`,
		to: `${period}-28`,
		today: '2026-01-01',
		running: false,
		since: '2024-01-01',
		figures: {
			distanceM: drives ? (DISTANCE[period] ?? 333_000) : 0,
			drives,
			drivingS: 3600,
			daysDriven: drives ? 2 : 0,
			longest: null,
			farthestM: null,
			newCells: null,
			busiest: null
		},
		before: null,
		days: [],
		hours: { weekday: hours, weekend: hours },
		usualPlace: null,
		stays: []
	};
}
/** A short way somewhere else for each month, as the trip endpoint answers. */
const track = (period: string, detail = '128m') => {
	const month = Number(period.slice(5));
	const ts = month * 100_000_000;
	const at = (i: number) => ({
		ts: ts + i * 60_000,
		lng: month + i / 100,
		lat: 46 + i / 100,
		speed: 50,
		course: 0,
		alt: 0
	});
	return { positions: [at(0), at(1)], metadata: { detail } };
};
/** The month a request is for, or "all": the start of its range. */
const periodOf = (url: string) => {
	const q = new URL(url, 'http://km.test').searchParams;
	const from = new Date(q.get('from') ?? q.get('period')!.split('/')[0]);
	if (from.getFullYear() <= 2010) return 'all';
	return `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}`;
};

/** Requests stay open until answered by hand. */
function server() {
	const open: { url: string; answer: (body: unknown, ok?: boolean) => void }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			if (!/^\/api\/(review|trip-replay)/.test(url)) return new Promise<Response>(() => {});
			return new Promise<Response>((resolve) => {
				open.push({
					url,
					answer: (body, ok = true) =>
						resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 500 }))
				});
			});
		})
	);
	const request = (period: string) =>
		open.findLast((r) => r.url.startsWith('/api/review?') && periodOf(r.url) === period)!;
	return {
		figures: async (period: string, drives?: number, more: object = {}) => {
			request(period).answer({ ...figures(period, drives), ...more });
			await settle();
		},
		track: async (period: string, body: unknown = track(period)) => {
			open.findLast((r) => r.url.startsWith('/api/trip-replay/') && periodOf(r.url) === period)!.answer(body);
			await settle();
		},
		fail: async (period: string) => {
			request(period).answer({}, false);
			await settle();
		}
	};
}
const settle = () => new Promise((r) => setTimeout(r, 5));

async function setup() {
	const api = server();
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	const devices = [{ serverId: 's', id: 1, name: 'd1', disabled: false, lastFixtime: null }];
	const view = render(Review, {
		props: {
			data: {
				authorizedDevices: devices,
				layerConfig: [
					{ minZoom: 0, maxZoom: 7, layerName: '2048m' },
					{ minZoom: 7, maxZoom: 11, layerName: '256m' },
					{ minZoom: 11, maxZoom: 24, layerName: '32m' }
				]
			}
		}
	});
	await settle();
	const $ = <T extends Element>(q: string) => view.container.querySelector<T>(q)!;
	const tap = async (name: RegExp) => {
		await fireEvent.click(view.getByRole('button', { name }));
		await settle();
	};
	return {
		api,
		tap,
		back: () => tap(/range before/),
		forth: () => tap(/range after/),
		foot: () => $('.foot').textContent!,
		heading: () => $('h1').textContent,
		dimmed: () => $('.sums').classList.contains('stale'),
		picture: () => $<HTMLButtonElement>('.go'),
		opacity: () => map.setPaintProperty.mock.lastCall?.[2],
		lines: () => map.setData.mock.lastCall![0].features.flatMap((f: { geometry: { coordinates: unknown[] } }) => f.geometry.coordinates),
		fits: () => map.fitBounds.mock.calls.map((c) => ({ west: c[0][0][0], ms: c[1].duration }))
	};
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	map.resize.length = 0;
	map.moved.length = 0;
});

describe('review, from month to month', () => {
	it('keeps the former figures and lines, dimmed, until each successor is there', async () => {
		const v = await setup();
		expect(v.foot()).toContain('Loading…');
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		expect(v.foot()).toContain('111');
		expect(v.dimmed()).toBe(false);
		expect(v.picture().disabled).toBe(false);

		await v.back();
		expect(v.heading()).toContain('September');
		expect(v.foot()).toContain('111');
		expect(v.foot()).not.toContain('Loading');
		expect(v.dimmed()).toBe(true);
		expect(v.opacity()).toBeLessThan(1);
		expect(v.lines().length).toBeGreaterThan(0);
		expect(v.picture().disabled).toBe(true);

		await v.api.track('2025-09');
		expect(v.opacity()).toBe(1);
		expect(v.dimmed()).toBe(true);
		// Ways of September beside figures of October: no picture of that.
		expect(v.picture().disabled).toBe(true);
		await fireEvent.click(v.picture());
		expect(openShare).not.toHaveBeenCalled();

		await v.api.figures('2025-09');
		expect(v.foot()).toContain('222');
		expect(v.dimmed()).toBe(false);
		await fireEvent.click(v.picture());
		const given = vi.mocked(openShare).mock.lastCall![0].period!;
		expect(given.review.period).toBe('2025-09-01/2025-09-28');
		expect(given.ways[0][0][0]).toBe(9);
		expect(given.starts).toEqual([900_000]);
		expect(vi.mocked(openShare).mock.lastCall![0].as).toBe('picture');
		await v.tap(/Video/);
		expect(vi.mocked(openShare).mock.lastCall![0].as).toBe('video');
	});

	it('moves the camera once per change: at once first, then gliding', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await v.back();
		await v.api.track('2025-09');
		await v.api.figures('2025-09');
		expect(v.fits()).toEqual([
			{ west: 10, ms: 0 },
			{ west: 9, ms: 350 }
		]);
		map.resize.forEach((resized) => resized());
		expect(v.fits().at(-1)).toEqual({ west: 9, ms: 0 });
		expect(v.fits()).toHaveLength(3);
	});

	it('counts only the last tap’s answers, dimmed through all of them', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await v.back();
		await v.back();
		await v.api.track('2025-09');
		await v.api.figures('2025-09');
		expect(v.foot()).toContain('111');
		expect(v.dimmed()).toBe(true);
		expect(v.fits()).toHaveLength(1);
		await v.api.track('2025-08');
		await v.api.figures('2025-08');
		expect(v.foot()).toContain('333');
		expect(v.dimmed()).toBe(false);
		expect(v.fits().map((f) => f.west)).toEqual([10, 8]);
	});

	it('clears the lines and leaves the camera for a month without drives', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await v.back();
		await v.api.track('2025-09', { runs: [], starts: [], tier: 7 });
		await v.api.figures('2025-09', 0);
		expect(v.foot()).toContain('September 2025');
		expect(v.lines()).toEqual([]);
		expect(v.fits()).toHaveLength(1);
	});

	it('lets the former figures and lines go on an error', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await v.back();
		await v.api.fail('2025-09');
		expect(v.foot()).toContain('could not be loaded');
		expect(v.foot()).not.toContain('111');
		expect(v.lines()).toEqual([]);
		expect(v.picture().disabled).toBe(true);
		// The track that arrives after the failure stays out.
		await v.api.track('2025-09');
		expect(v.lines()).toEqual([]);
		await v.forth();
		expect(v.foot()).toContain('Loading…');
	});
});

describe('review of the whole record', () => {
	it('names the span, drops the arrows and comes back to the month', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await v.tap(/^All$/);
		await v.api.track('all', track('2025-01'));
		await v.api.figures('all', 3, {
			from: '2024-01-01',
			to: '2025-10-20',
			since: '2024-01-01',
			today: '2025-10-20',
			whole: true,
			days: [['2024-03-02', 5000, null]]
		});
		expect(v.heading()).toBe('2024 to 2025');
		expect(document.querySelectorAll('.step.none')).toHaveLength(2);
		expect(document.querySelectorAll('.record .day')).toHaveLength(24);
		await fireEvent.click(document.querySelector('.record .day.rec')!);
		await settle();
		expect(v.heading()).toBe('March 2024');
	});
});

describe('the period in the sheet of picture and video', () => {
	it('is the page’s, and the sheet’s review follows once both answers are there', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		await fireEvent.click(v.picture());
		const { pages } = vi.mocked(openShare).mock.lastCall![0];
		const state = () => get(pages!.state)!;
		const first = state().subject;

		// Two quick picks: only the last one is shown.
		const pick = async (month: number) => {
			pages!.setStart(new Date(2025, month - 1, 1));
			pages!.setEnd(new Date(2025, month, 0, 23, 59, 59, 999));
			await settle();
		};
		await pick(9);
		await pick(8);
		expect(v.heading()).toContain('August');
		expect([state().start.getMonth(), state().current]).toEqual([7, false]);
		await v.api.figures('2025-09');
		await v.api.track('2025-09');
		expect(state().subject).toBe(first);

		await v.api.figures('2025-08');
		expect(state().current).toBe(false);
		await v.api.track('2025-08');
		expect(state().current).toBe(true);
		expect(state().subject.review.period).toBe('2025-08-01/2025-08-28');
	});
});

describe('the ways on a map zoomed in past their points', () => {
	it('asks the trip endpoint for the part in view, through the loader', async () => {
		const v = await setup();
		await v.api.track('2025-10', track('2025-10', '2048m'));
		await v.api.figures('2025-10');
		await settle();
		const asked = vi
			.mocked(fetch)
			.mock.calls.map((c) => new URL(String(c[0]), 'http://km.test'))
			.filter((u) => u.pathname.startsWith('/api/trip-replay/'))
			.map((u) => [u.searchParams.get('zoom'), u.searchParams.get('bbox')]);
		// The skeleton round the world, then twice the view at its tier's zoom.
		expect(asked).toEqual([
			['11', '-180,-85,180,85'],
			['7', '7.5,45.5,9.5,47.5']
		]);
	});
});

describe('a view set by hand', () => {
	it('holds over another period, moves no camera and is dropped by the round button', async () => {
		const v = await setup();
		await v.api.track('2025-10');
		await v.api.figures('2025-10');
		map.moved.forEach((cb) => cb({ originalEvent: {} }));
		await settle();
		const fits = map.fitBounds.mock.calls.length;
		await v.back();
		await v.api.track('2025-09');
		await v.api.figures('2025-09');
		expect(map.fitBounds.mock.calls.length).toBe(fits);
		await fireEvent.click(v.picture());
		expect(vi.mocked(openShare).mock.lastCall![0].period!.view).toEqual([
			[8, 46],
			[9, 47]
		]);
		await v.tap(/Reset view/);
		expect(map.fitBounds.mock.calls.length).toBe(fits + 1);
		await fireEvent.click(v.picture());
		expect(vi.mocked(openShare).mock.lastCall![0].period!.view).toBeNull();
	});
});
