// The places page: a found place is dismissed with one tap and taken back from the
// bar; without the dismissed ones there is no list to save from.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import Places from '../../src/routes/(protected)/statistics/places/+page.svelte';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://km.test/statistics/places'), data: {} }) };
});
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	replaceState: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
vi.mock('$lib/utils/mapInit', () => ({ createKalaMap: () => null }));
vi.mock('$lib/utils/placeSuggest', () => ({
	suggestNames: async () => [],
	orderNames: (names: unknown[]) => names
}));

class Observer {
	observe() {}
	unobserve() {}
	disconnect() {}
}

// Invented: two stays at one spot, ten days ago.
const from = Date.now() - 10 * 86_400_000;
const stays = [0, 7_200_000].map((d) => [20, 10, from + d, from + d + 3_600_000, 3600, null]);

function server(dismissedStatus = 200) {
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
		if (url === '/api/devices') return Response.json([{ serverId: 's', id: 1, name: 'd1' }]);
		if (url.startsWith('/api/places/stays')) return Response.json({ stays });
		if (url === '/api/places') return Response.json({ places: [] });
		if (init?.method === 'DELETE') return new Response(null, { status: 204 });
		if (init?.method === 'POST') {
			const circle = JSON.parse(String(init.body));
			return Response.json({ dismissed: { id: 5, ...circle } }, { status: 201 });
		}
		return Response.json({ dismissed: [] }, { status: dismissedStatus });
	});
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('IntersectionObserver', Observer);
	vi.stubGlobal('ResizeObserver', Observer);
	return fetchMock;
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('dismissing a found place', () => {
	it('takes the row away without reading again, and Undo brings it back', async () => {
		const fetchMock = server();
		const view = render(Places);
		const dismiss = await view.findByRole('button', { name: 'Dismiss' });
		const before = fetchMock.mock.calls.length;
		await fireEvent.click(dismiss);
		await view.findByText('Dismissed 1 place');
		expect(view.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		expect(fetchMock.mock.calls.slice(before)).toHaveLength(1);
		// Wide enough for later stays that end off the middle.
		expect(JSON.parse(String(fetchMock.mock.calls[before][1]!.body))).toEqual({
			lat: 10,
			lon: 20,
			radiusM: 75
		});

		await fireEvent.click(view.getByRole('button', { name: 'Undo' }));
		await view.findByRole('button', { name: 'Dismiss' });
		expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/places/dismissed/5');
		expect(view.queryByText('Dismissed 1 place')).toBeNull();
	});

	it('lists nothing when the dismissed places cannot be read', async () => {
		const fetchMock = server(500);
		const view = render(Places);
		await view.findByText('The dismissed places could not be loaded.');
		expect(view.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		expect(fetchMock.mock.calls.some(([u]) => u.startsWith('/api/places/stays'))).toBe(false);
	});
});
