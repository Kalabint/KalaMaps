// The places page: a found place is dismissed with one tap and taken back from the
// bar; without the dismissed ones there is no list to save from.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { selectedDevices } from '$lib/stores/devices';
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

const device = (id: number, disabled = false) => ({
	serverId: 's',
	id,
	name: `d${id}`,
	disabled
});
const open = (...devices: ReturnType<typeof device>[]) =>
	render(Places, { props: { data: { authorizedDevices: devices } } });
const select = (...ids: number[]) =>
	selectedDevices.setAll(ids.map((deviceId) => ({ serverId: 's', deviceId })));
/** The stays requests so far, their parameters read. */
const asked = (fetchMock: { mock: { calls: unknown[][] } }) =>
	fetchMock.mock.calls
		.map((c) => new URL(String(c[0]), 'http://km.test'))
		.filter((u) => u.pathname === '/api/places/stays')
		.map((u) => Object.fromEntries(u.searchParams) as Record<string, string>);

// Invented: two stays at one spot, ten days ago.
const from = Date.now() - 10 * 86_400_000;
const stays = [0, 7_200_000].map((d) => [20, 10, from + d, from + d + 3_600_000, 3600, null]);

function server(dismissedStatus = 200) {
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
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
	selectedDevices.clear();
});

// First in the file: the selection is seeded once per page load.
describe('the devices and the range asked for', () => {
	it('seeds a first visit with the enabled devices and asks for their last year', async () => {
		const fetchMock = server();
		const view = open(device(1), device(2), device(3, true));
		await view.findByRole('button', { name: 'Dismiss' });
		await vi.waitFor(() => expect(asked(fetchMock)).toHaveLength(2));
		expect(asked(fetchMock).map((q) => q.device)).toEqual(['s:1', 's:2']);
		const { from, to } = asked(fetchMock)[0];
		const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
		expect(days).toBeGreaterThanOrEqual(365);
		expect(days).toBeLessThan(367);
	});

	it('asks only for a device newly selected, and for nothing with none', async () => {
		const fetchMock = server();
		select(1);
		const view = open(device(1), device(2));
		await view.findByRole('button', { name: 'Dismiss' });
		expect(asked(fetchMock).map((q) => q.device)).toEqual(['s:1']);
		select(1, 2);
		await vi.waitFor(() => expect(view.queryByText(/^Reading/)).toBeNull());
		expect(asked(fetchMock).map((q) => q.device)).toEqual(['s:1', 's:2']);
		select(2);
		await new Promise((r) => setTimeout(r));
		expect(asked(fetchMock)).toHaveLength(2);
		selectedDevices.clear();
		await view.findByText('No device selected.');
		expect(view.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		expect(asked(fetchMock)).toHaveLength(2);
	});

	it('asks again for another range, and nothing for one that ends before it starts', async () => {
		const fetchMock = server();
		select(1);
		const view = open(device(1));
		await view.findByRole('button', { name: 'Dismiss' });
		await fireEvent.click(view.getByRole('button', { name: 'Month' }));
		await vi.waitFor(() => expect(asked(fetchMock)).toHaveLength(2));
		const [year, month] = asked(fetchMock);
		expect(month.from > year.from).toBe(true);

		await fireEvent.click(view.getByTitle('Exact dates and shifting'));
		const [start, end] = view.container.querySelectorAll<HTMLInputElement>('.tr-panel .km-date input');
		const type = async (input: HTMLInputElement, value: string) => {
			await fireEvent.input(input, { target: { value } });
			await new Promise((r) => setTimeout(r));
		};
		await type(end, '2011-03-01 00:00');
		expect(end.value).toBe('2011-03-01 00:00');
		expect(asked(fetchMock)).toHaveLength(2);
		await type(start, '2011-02-01 00:00');
		await vi.waitFor(() => expect(asked(fetchMock)).toHaveLength(3));
		// The field keeps the seconds it held, so only the day is compared.
		const { from, to } = asked(fetchMock)[2];
		expect([new Date(from), new Date(to)].map((d) => d.toDateString())).toEqual(
			[new Date(2011, 1, 1), new Date(2011, 2, 1)].map((d) => d.toDateString())
		);
	});

	it('holds the head while a tap is saved', async () => {
		const fetchMock = server();
		select(1);
		const view = open(device(1));
		const dismiss = await view.findByRole('button', { name: 'Dismiss' });
		let answer = () => {};
		fetchMock.mockImplementationOnce(
			() =>
				new Promise<Response>((done) => {
					answer = () => done(Response.json({ dismissed: { id: 5 } }, { status: 201 }));
				})
		);
		const head = view.container.querySelector<HTMLElement>('.head')!;
		await fireEvent.click(dismiss);
		// jsdom has no `inert`: Svelte sets the property.
		expect(head.inert).toBe(true);
		answer();
		await vi.waitFor(() => expect(head.inert).toBe(false));
	});
});

describe('dismissing a found place', () => {
	it('takes the row away without reading again, and Undo brings it back', async () => {
		const fetchMock = server();
		select(1);
		const view = open(device(1));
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
		select(1);
		const view = open(device(1));
		await view.findByText('The dismissed places could not be loaded.');
		expect(view.queryByRole('button', { name: 'Dismiss' })).toBeNull();
		expect(fetchMock.mock.calls.some(([u]) => u.startsWith('/api/places/stays'))).toBe(false);
	});
});

describe('the answers of the devices', () => {
	/** Three devices whose stays are answered by hand, in the order asked. */
	function held() {
		const answer: (() => void)[] = [];
		select(1, 2, 3);
		vi.stubGlobal('fetch', async (url: string) => {
			if (url.startsWith('/api/places/stays'))
				return new Promise<Response>((done) => answer.push(() => done(Response.json({ stays }))));
			return Response.json(url === '/api/places' ? { places: [] } : { dismissed: [] });
		});
		vi.stubGlobal('IntersectionObserver', Observer);
		vi.stubGlobal('ResizeObserver', Observer);
		return answer;
	}
	const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
	afterEach(() => vi.useRealTimers());

	it('reach the page at most once a second, and at once with the last', async () => {
		vi.useFakeTimers();
		const answer = held();
		const view = open(device(1), device(2), device(3));
		await pass();
		answer[0]();
		await pass();
		view.getByText('Reading 1 of 3 devices…');
		answer[1]();
		await pass(900);
		view.getByText('Reading 1 of 3 devices…');
		await pass(100);
		view.getByText('Reading 2 of 3 devices…');
		answer[2]();
		await pass();
		expect(view.queryByText(/^Reading/)).toBeNull();
	});

	it('of a range that was left never arrive in the next', async () => {
		vi.useFakeTimers();
		const answer = held();
		const view = open(device(1), device(2), device(3));
		await pass();
		answer[0]();
		await pass();
		// Waits for its turn as the range changes.
		answer[1]();
		await pass();
		await fireEvent.click(view.getByRole('button', { name: 'Month' }));
		await pass(2000);
		view.getByText('Reading 0 of 3 devices…');
		answer[2]();
		await pass(2000);
		view.getByText('Reading 0 of 3 devices…');
	});
});
