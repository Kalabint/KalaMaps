// Pulse and the review ask for their figures from the device list the page's own
// load brought, without waiting for the fresh list.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import Review from '../../src/routes/(protected)/statistics/review/+page.svelte';
import Pulse from '../../src/routes/(protected)/statistics/+page.svelte';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://km.test/statistics'), data: {} }) };
});
vi.mock('$app/navigation', () => ({
	replaceState: vi.fn(),
	goto: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
vi.mock('$lib/utils/live/traccar_ws', () => ({ openTRCWebSocket: vi.fn() }));
vi.mock('maplibre-gl', () => ({ default: {} }));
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

/** Every request stays open: what is asked for here waited for no answer. */
function asked() {
	const fetchMock = vi.fn((_url: string) => new Promise<Response>(() => {}));
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('ResizeObserver', Observer);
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
		render(Review, { props: { data: { authorizedDevices: devices } } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/review?device=s:2&'))).toBe(true);
	});

	it('Pulse: the main device', async () => {
		const urls = asked();
		const data = { authorizedDevices: devices, user: { prefs: { mainDevice: 's:1' } } };
		render(Pulse, { props: { data } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/pulse?') && u.includes('device=s:1'))).toBe(true);
	});

	it('Pulse: without a named device, the fleet', async () => {
		const urls = asked();
		render(Pulse, { props: { data: { authorizedDevices: devices } } });
		await settle();
		expect(urls()).toContain('/api/devices');
		expect(urls().some((u) => u.startsWith('/api/pulse?') && !u.includes('device='))).toBe(true);
	});
});
