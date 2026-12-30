// Stepping through the months of the review: the former answers stay, dimmed,
// until their successors are there, and the camera moves once per change.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import Review from '../../src/routes/(protected)/insights/review/+page.svelte';
import { get } from 'svelte/store';
import { openShare } from '../../src/lib/share/open';
import { parseReviewPeriod } from '../../src/lib/shared/review';

const map = vi.hoisted(() => ({
	fitBounds: vi.fn(),
	setData: vi.fn(),
	setPaintProperty: vi.fn(),
	resize: [] as (() => void)[]
}));
vi.mock('maplibre-gl', () => ({
	setWorkerUrl: () => {},
	Map: class {
			fitBounds = map.fitBounds;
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
			on = (_: string, cb: () => void) => map.resize.push(cb);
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
			url: new URL('http://km.test/insights/review?period=2025-10'),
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
		period,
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
/** A short way somewhere else for each month. */
const track = (period: string) => {
	const at = Number(period.slice(5)) * 100_000;
	return { runs: [[at, 4_600_000, 1000, 1000]], starts: [at], tier: 7 };
};

/** Requests stay open until answered by hand. */
function server() {
	const open: { url: string; answer: (body: unknown, ok?: boolean) => void }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			if (!url.startsWith('/api/review')) return new Promise<Response>(() => {});
			return new Promise<Response>((resolve) => {
				open.push({
					url,
					answer: (body, ok = true) =>
						resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 500 }))
				});
			});
		})
	);
	const request = (path: string, period: string) =>
		open.findLast((r) => r.url.startsWith(`${path}?`) && r.url.includes(`period=${period}&`))!;
	return {
		figures: async (period: string, drives?: number, more: object = {}) => {
			request('/api/review', period).answer({ ...figures(period, drives), ...more });
			await settle();
		},
		track: async (period: string, body: unknown = track(period)) => {
			request('/api/review/track', period).answer(body);
			await settle();
		},
		fail: async (period: string) => {
			request('/api/review', period).answer({}, false);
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
	const view = render(Review, { props: { data: { authorizedDevices: devices } } });
	await settle();
	const $ = <T extends Element>(q: string) => view.container.querySelector<T>(q)!;
	const tap = async (name: RegExp) => {
		await fireEvent.click(view.getByRole('button', { name }));
		await settle();
	};
	return {
		api,
		tap,
		back: () => tap(/month before/),
		forth: () => tap(/month after/),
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
		expect(given.review.period).toBe('2025-09');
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

		// Two quick steps back: only the last one is shown.
		pages!.pick(parseReviewPeriod('2025-09')!);
		await settle();
		pages!.pick(parseReviewPeriod('2025-08')!);
		await settle();
		expect(v.heading()).toContain('August');
		expect([state().title, state().current]).toEqual(['August 2025', false]);
		await v.api.figures('2025-09');
		await v.api.track('2025-09');
		expect(state().subject).toBe(first);

		await v.api.figures('2025-08');
		expect(state().current).toBe(false);
		await v.api.track('2025-08');
		expect(state().current).toBe(true);
		expect(state().subject.review.period).toBe('2025-08');
	});
});

describe('the ways on a map zoomed in past their points', () => {
	it('asks for the part in view from a finer tier', async () => {
		const v = await setup();
		await v.api.track('2025-10', { ...track('2025-10'), tier: 12 });
		await v.api.figures('2025-10');
		const asked = vi.mocked(fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.includes('view='));
		expect(asked).toHaveLength(1);
		const q = new URL(asked[0], 'http://km.test').searchParams;
		expect([q.get('tier'), q.get('period')]).toEqual(['9', '2025-10']);
		// Half the view around it.
		expect(q.get('view')!.split(',').map(Number)).toEqual([7.5, 45.5, 9.5, 47.5]);
	});
});
