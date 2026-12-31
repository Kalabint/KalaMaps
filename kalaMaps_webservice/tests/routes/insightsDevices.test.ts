// Pulse and the review ask for their figures from the device list the page's own
// load brought, without waiting for the fresh list.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import Review from '../../src/routes/(protected)/insights/review/+page.svelte';
import Pulse from '../../src/routes/(protected)/insights/+page.svelte';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://km.test/insights'), data: {} }) };
});
vi.mock('$app/navigation', () => ({
	replaceState: vi.fn(),
	goto: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
vi.mock('$lib/utils/live/traccar_ws', () => ({ openTRCWebSocket: vi.fn() }));
vi.mock('maplibre-gl', () => ({}));
vi.mock('$lib/utils/mapWorker', () => ({}));
vi.mock('$lib/picture/basemap', () => ({
	FULL_CREDIT: '',
	MAP_CREDIT: '',
	quietMapStyle: () => new Promise(() => {})
}));

const device = (id: number, lastFixtime: string) => ({
	serverId: 's',
	id,
	name: `d${id}`,
	disabled: false,
	lastFixtime
});
const devices = [device(1, '2026-01-01T00:00:00Z'), device(2, '2026-01-02T00:00:00Z')];
const mainIsOne = { ...USER_PREFS_DEFAULTS, mainDevice: 's:1' };

/** Every request stays open: what is asked for here waited for no answer. */
function asked() {
	const fetchMock = vi.fn((_url: string) => new Promise<Response>(() => {}));
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('ResizeObserver', Observer);
	vi.stubGlobal('IntersectionObserver', Observer);
	return () => fetchMock.mock.calls.map((c) => decodeURIComponent(String(c[0])));
}
const settle = () => new Promise((r) => setTimeout(r));
class Observer {
	observe() {}
	unobserve() {}
	disconnect() {}
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('figures beside the device list', () => {
	it('review: the newest device of the page load', async () => {
		const urls = asked();
		render(Review, { props: { data: { authorizedDevices: devices, layerConfig: [] } } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/review?device=s:2&'))).toBe(true);
	});

	it('Pulse: the main device', async () => {
		const urls = asked();
		const data = { authorizedDevices: devices, user: { prefs: mainIsOne } };
		render(Pulse, { props: { data } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/pulse?') && u.includes('device=s:1'))).toBe(true);
	});

	it('Pulse: a named device before the first answer shows no date yet, and no error', async () => {
		asked();
		const data = { authorizedDevices: devices, user: { prefs: mainIsOne } };
		const { container, getByRole } = render(Pulse, { props: { data } });
		await settle();
		await fireEvent.click(getByRole('tab', { name: 'Device' }));
		await settle();
		expect(container.querySelector('[data-wid]')).not.toBeNull();
		expect(container.querySelector('.hero .eyebrow')?.textContent).toContain('last fix');
		expect(container.textContent).not.toMatch(/Invalid|NaN/);
	});

	it('Pulse: without a named device, the fleet', async () => {
		const urls = asked();
		render(Pulse, { props: { data: { authorizedDevices: devices } } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/pulse?') && !u.includes('device='))).toBe(true);
	});
});

describe('Pulse with every device silent', () => {
	const cell = (day: string, lastFix: string) => ({
		day,
		distanceM: 5000,
		movingS: 600,
		rows: 10,
		lastFixMs: Date.parse(lastFix)
	});
	const days = ['2026-01-01', '2026-01-02', '2026-01-03'];
	const byDay = [cell('2026-01-02', '2026-01-02T00:00:00Z')];
	const pulse = (row: object) => ({ days, today: '2026-01-03', devices: [row] });

	it('opens the one that reported last, on its last day with data', async () => {
		const fetchMock = vi.fn((url: string) => {
			const u = decodeURIComponent(url);
			if (u === '/api/devices') return Promise.resolve(Response.json(devices));
			if (!u.startsWith('/api/pulse?')) return new Promise<Response>(() => {});
			const key = u.includes('device=s:2') ? 's:2' : 's:1';
			return Promise.resolve(Response.json(pulse({ key, byDay })));
		});
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('ResizeObserver', Observer);
	vi.stubGlobal('IntersectionObserver', Observer);
		vi.stubGlobal('IntersectionObserver', Observer);
		const { container, getByRole } = render(Pulse, {
			props: { data: { authorizedDevices: devices } }
		});
		// The page opens on All devices; the default is what the Device tab shows.
		await fireEvent.click(getByRole('tab', { name: 'Device' }));
		await vi.waitFor(() => {
			expect(container.querySelector('.device-panel .fl-text')?.textContent?.trim()).toBe('d2');
			expect(container.querySelector('.hero .eyebrow')?.textContent).not.toContain('today ·');
			expect(container.querySelector('.hero .big')?.textContent).toContain('5');
		});
	});

	it('says there is no device only for a list without one', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string) =>
				Promise.resolve(Response.json(url === '/api/devices' ? [] : { devices: [] }))
			)
		);
		vi.stubGlobal('ResizeObserver', Observer);
	vi.stubGlobal('IntersectionObserver', Observer);
		const data = { authorizedDevices: [], user: { isAdmin: true } };
		const { container, getByRole } = render(Pulse, { props: { data } });
		await fireEvent.click(getByRole('tab', { name: 'Device' }));
		await vi.waitFor(() =>
			expect(container.querySelector('.hint')?.textContent).toContain('No devices yet.')
		);
		expect(container.querySelector('a[href="/settings/connections"]')).not.toBeNull();
	});
});
