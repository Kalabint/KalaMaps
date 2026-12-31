import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { openQuestion } from '$lib/confirm/store';
import { afterNavigate, invalidateAll } from '$app/navigation';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(), afterNavigate: vi.fn() }));
vi.stubGlobal('fetch', vi.fn());

import DevicesPage from '../../../src/routes/(protected)/settings/devices/+page.svelte';

beforeEach(() => {
	vi.mocked(fetch).mockReset();
	vi.mocked(fetch).mockImplementation(async () => new Response('{"serverId":null,"devices":[]}'));
});

const dev = (over: Record<string, unknown> = {}) => ({
	serverId: 'osmand',
	id: 1,
	name: 'Kala phone',
	uniqueId: 'kp1',
	source: 'osmand',
	lastFixtime: null as string | null,
	dismissable: false,
	...over
});
const page = (devices: unknown[], over: Record<string, unknown> = {}) =>
	({
		isAdmin: true,
		devices,
		serverNames: {},
		looks: {},
		mainDevice: null,
		...over
	}) as never;
const draw = (devices: unknown[], over: Record<string, unknown> = {}) =>
	render(DevicesPage, { data: page(devices, over) });
const lines = (c: HTMLElement) => [...c.querySelectorAll('tr.dev-line')];
const sent = () =>
	vi
		.mocked(fetch)
		.mock.calls.filter(([, init]) => init?.method)
		.map(([url, init]) => [init!.method, String(url), JSON.parse(String(init!.body))]);

describe('Devices page: the list', () => {
	const hours = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

	it('keeps the order it is given, each line with its state and a link to its page', () => {
		const { container } = draw([
			dev({ lastFixtime: new Date().toISOString() }),
			dev({ id: 2, name: 'Quiet', lastFixtime: hours(3) }),
			dev({ id: 3, name: 'Unheard' })
		]);
		expect(lines(container).map((l) => l.querySelector('.dev-meta')?.textContent?.trim())).toEqual([
			'Online',
			'3 hours ago',
			'No fix yet'
		]);
		expect(lines(container).map((l) => l.querySelector('a')?.getAttribute('href'))).toEqual(
			[1, 2, 3].map((n) => `/settings/devices/osmand:${n}`)
		);
	});

	it('takes the state of a Traccar device from the live snapshot', async () => {
		vi.mocked(fetch).mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						serverId: 'tc',
						devices: [{ deviceId: 1, status: 'online', lastUpdate: hours(5) }]
					})
				)
		);
		const { container } = draw([
			dev({ serverId: 'tc', source: 'traccar', lastFixtime: hours(5), category: 'car' })
		]);
		await waitFor(() => expect(lines(container)[0]).toHaveTextContent('Online'));
		expect(lines(container)[0].querySelector('.icon')).toHaveTextContent('directions_car');
	});

	it('shows the icon of the category and the star on the main device only', () => {
		const { container } = draw([dev(), dev({ id: 2, name: 'Second', category: 'animal' })], {
			mainDevice: 'osmand:2'
		});
		expect(lines(container).map((l) => l.querySelector('.icon')?.textContent)).toEqual([
			'location_on',
			'pets'
		]);
		expect(lines(container).map((l) => !!l.querySelector('.star'))).toEqual([false, true]);
	});

	it('heads each server by its name alone, also when a search leaves one', async () => {
		const r = draw([dev(), dev({ serverId: 'tc', id: 7, name: 'Car', source: 'traccar' })], {
			serverNames: { tc: 'Home server' }
		});
		const heads = () =>
			[...r.container.querySelectorAll('.server-row')].map((h) => h.textContent);
		expect(heads()).toHaveLength(2);
		await fireEvent.input(r.getByRole('searchbox'), { target: { value: 'car' } });
		expect(heads()).toHaveLength(1);
		expect(heads()[0]).toContain('Home server');
		expect(heads()[0]).not.toMatch(/\btc\b/);
		await fireEvent.input(r.getByRole('searchbox'), { target: { value: 'zzz' } });
		expect(r.container).toHaveTextContent('No device matches “zzz”.');
	});

	it('has no control of what is stored', () => {
		const { container } = draw([dev({ serverId: 'tc', source: 'traccar' })]);
		expect(container.querySelectorAll('.seg-btn, .dev-delete, .import-open')).toHaveLength(0);
		// the line's tick and the search row's
		expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
		expect(container.querySelector('.toggle')).toBeNull();
	});

	it('without a device says how one gets in', () => {
		expect(draw([]).container.querySelector('a[href="/settings/connections?guide=1"]')).not.toBeNull();
		const user = draw([], { isAdmin: false }).container;
		expect(user).toHaveTextContent('An administrator has to connect Traccar or add a phone.');
	});
});

describe('Devices page: several devices at once', () => {
	type Drawn = ReturnType<typeof draw>;
	const box = (r: Drawn, name: string) =>
		r.getByRole('checkbox', { name: `Select ${name}` }) as HTMLInputElement;
	const head = (r: Drawn) =>
		r.getByRole('checkbox', { name: 'Tick or untick all devices shown' }) as HTMLInputElement;
	const button = (r: Drawn, name: string) => r.queryByRole('button', { name });
	const bar = (r: Drawn) => r.container.querySelector('.bulk-what')!.textContent;
	const TWO = [dev(), dev({ id: 2, name: 'Second' })];
	const LOOKS = { 'osmand:2': { color: 1 } };

	it('a tick selects and stores nothing; the bar counts and clears, also by Escape', async () => {
		const r = draw(TWO, { looks: { 'osmand:1': { atStart: false } } });
		expect(box(r, 'Kala phone').checked).toBe(false);
		expect(button(r, 'On')).toBeNull();
		await fireEvent.click(box(r, 'Kala phone'));
		expect(bar(r)).toBe('1 selected');
		expect(head(r)).toMatchObject({ checked: false, indeterminate: true });
		await fireEvent.click(button(r, 'Clear the selection')!);
		expect(box(r, 'Kala phone').checked).toBe(false);
		await fireEvent.click(head(r));
		expect(bar(r)).toBe('2 selected');
		await fireEvent.keyDown(box(r, 'Second'), { key: 'Escape' });
		expect(button(r, 'On')).toBeNull();
		expect(box(r, 'Second').checked).toBe(false);
		expect(sent()).toEqual([]);
	});

	it('leaves Escape to a search with text', async () => {
		const r = draw(TWO);
		await fireEvent.click(head(r));
		const search = r.getByRole('searchbox');
		await fireEvent.input(search, { target: { value: 'sec' } });
		await fireEvent.keyDown(search, { key: 'Escape' });
		expect(bar(r)).toBe('1 selected');
	});

	it('the head takes what the search shows, never a pending phone', async () => {
		const r = draw([...TWO, dev({ id: 3, name: 'Second new', dismissable: true })]);
		expect(box(r, 'Second new')).toMatchObject({ disabled: true, checked: false });
		await fireEvent.input(r.getByRole('searchbox'), { target: { value: 'second' } });
		await fireEvent.click(head(r));
		expect(bar(r)).toBe('1 selected');
		await fireEvent.click(button(r, 'Off')!);
		await waitFor(() =>
			expect(sent().map((c) => c[2])).toEqual([
				{ deviceLooks: { 'osmand:2': { atStart: false } } }
			])
		);
	});

	it.each([
		['Off', { 'osmand:1': { atStart: false }, 'osmand:2': { color: 1, atStart: false } }],
		['Hide', { 'osmand:1': { hidden: true }, 'osmand:2': { color: 1, hidden: true } }]
	])('%s is one write for all selected, and the selection is gone', async (name, stored) => {
		const r = draw(TWO, { looks: LOOKS });
		await fireEvent.click(head(r));
		await fireEvent.click(button(r, name)!);
		await waitFor(() => expect(button(r, 'Clear the selection')).toBeNull());
		expect(sent()).toEqual([['PUT', '/api/user/prefs', { deviceLooks: stored }]]);
		expect(box(r, 'Kala phone').checked).toBe(false);
	});

	it('On and Show take the defaults out of the stored looks', async () => {
		const looks = { 'osmand:1': { atStart: false }, 'osmand:2': { color: 1, hidden: true } };
		const r = draw(TWO, { looks });
		await fireEvent.click(head(r));
		await fireEvent.click(button(r, 'On')!);
		await waitFor(() => expect(sent()).toHaveLength(1));
		await waitFor(() => expect(box(r, 'Kala phone').disabled).toBe(false));
		await fireEvent.click(head(r));
		await fireEvent.click(button(r, 'Show')!);
		await waitFor(() => expect(sent()).toHaveLength(2));
		expect(sent().map((c) => c[2].deviceLooks)).toEqual([
			{ 'osmand:2': { color: 1, hidden: true } },
			{ 'osmand:1': { atStart: false }, 'osmand:2': { color: 1 } }
		]);
	});

	it('offers Hide where one is shown, Show where one is hidden', async () => {
		const r = draw(TWO, { looks: { 'osmand:2': { hidden: true } } });
		const offered = () => ['Hide', 'Show'].filter((n) => button(r, n));
		await fireEvent.click(box(r, 'Kala phone'));
		expect(offered()).toEqual(['Hide']);
		await fireEvent.click(box(r, 'Second'));
		expect(offered()).toEqual(['Hide', 'Show']);
		await fireEvent.click(box(r, 'Kala phone'));
		expect(offered()).toEqual(['Show']);
	});

	it('says in a line only what is not as usual', () => {
		const r = draw([...TWO, dev({ id: 3, name: 'Third' })], {
			looks: { 'osmand:2': { atStart: false }, 'osmand:3': { atStart: false, hidden: true } }
		});
		expect(lines(r.container).map((l) => l.querySelector('.dev-meta')!.textContent)).toEqual([
			expect.not.stringContaining('not on Map'),
			expect.stringMatching(/No fix yet\s*not on Map/),
			expect.stringMatching(/Hidden\s*not on Map/)
		]);
	});

	it('is busy during the write and takes it back when the server refuses', async () => {
		const r = draw([dev()]);
		let answer!: (res: Response) => void;
		vi.mocked(fetch).mockImplementation(() => new Promise((res) => (answer = res)));
		await fireEvent.click(box(r, 'Kala phone'));
		await fireEvent.click(button(r, 'Off')!);
		expect(r.container).toHaveTextContent('not on Map');
		expect(button(r, 'On')).toBeDisabled();
		expect(box(r, 'Kala phone')).toBeDisabled();
		answer(new Response('{"message":"The database is busy"}', { status: 503 }));
		await waitFor(() => expect(r.container).toHaveTextContent('The database is busy'));
		await waitFor(() => expect(r.container).not.toHaveTextContent('not on Map'));
		expect(box(r, 'Kala phone').checked).toBe(true);
		expect(button(r, 'On')).toBeEnabled();
	});

	it('takes it back when the server cannot be reached', async () => {
		const r = draw([dev()]);
		vi.mocked(fetch).mockRejectedValue(new TypeError('offline'));
		await fireEvent.click(box(r, 'Kala phone'));
		await fireEvent.click(button(r, 'Hide')!);
		await waitFor(() => expect(r.container).toHaveTextContent('Could not reach the server.'));
		expect(r.container).not.toHaveTextContent('Hidden');
		expect(button(r, 'Hide')).toBeEnabled();
	});
});

describe('Devices page: add a device', () => {
	const button = (r: ReturnType<typeof draw>) => r.queryByRole('button', { name: /Add device/ });

	it('opens above the list and then stands under the line of what it added', async () => {
		const r = draw([dev()]);
		await fireEvent.click(button(r)!);
		const uid = (r.getByTestId('phone-uid') as HTMLInputElement).value;
		expect(r.container.querySelector('.loose')).toContainElement(r.getByTestId('phone-name'));
		vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 201 }));
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Fresh' } });
		await fireEvent.click(r.getByTestId('phone-add'));
		await waitFor(() => expect(r.getByTestId('phone-qr')).toBeInTheDocument());
		await r.rerender({ data: page([dev(), dev({ id: 2, name: 'Fresh', uniqueId: uid })]) });
		expect(r.container.querySelector('.loose')).toBeNull();
		const rows = r.container.querySelectorAll('.dtable > tbody > tr');
		expect(rows[2]).toContainElement(r.getByTestId('phone-qr'));
	});

	it.each([
		['?add=1', true, true],
		['', true, false],
		['?add=1', false, false]
	])('arriving with "%s" as admin %s opens the form: %s', async (query, isAdmin, open) => {
		vi.mocked(afterNavigate).mockClear();
		const r = draw([], { isAdmin });
		for (const [done] of vi.mocked(afterNavigate).mock.calls)
			done({ to: { url: new URL(`http://h/settings/devices${query}`) } } as never);
		await new Promise((res) => setTimeout(res));
		expect(r.queryByTestId('phone-name') !== null).toBe(open);
		expect(button(r) !== null).toBe(isAdmin);
	});
});

describe('Devices page: phones', () => {
	const PENDING = dev({ dismissable: true });

	it('a pending phone is accepted with the default history, or dismissed after a question', async () => {
		const r = draw([PENDING]);
		expect(r.container).toHaveTextContent('Waiting to be accepted');
		expect(r.getByRole('checkbox', { name: 'Select Kala phone' })).toBeDisabled();
		await fireEvent.click(r.getByRole('button', { name: 'Accept' }));
		await waitFor(() =>
			expect(sent()).toEqual([
				['PUT', '/api/devices/1/coverage', { mode: 'window', serverId: 'osmand' }]
			])
		);
		await waitFor(() =>
			expect(r.getByRole('button', { name: 'Dismiss Kala phone' })).toBeEnabled()
		);
		await fireEvent.click(r.getByRole('button', { name: 'Dismiss Kala phone' }));
		expect(sent()).toHaveLength(1);
		get(openQuestion)!.answer(true);
		await waitFor(() =>
			expect(sent()[1]).toEqual(['POST', '/api/devices/1/dismiss', { serverId: 'osmand' }])
		);
	});

	it('a user has neither, nor the card; a Traccar device has no card either', () => {
		for (const r of [
			draw([PENDING], { isAdmin: false }),
			draw([dev({ serverId: 'tc', source: 'traccar' })])
		]) {
			expect(r.queryByRole('button', { name: /^(Accept|Dismiss|Set up|Edit)/ })).toBeNull();
			r.unmount();
		}
	});

	it('the card opens under its own line, moves to another, closes on a second click', async () => {
		const r = draw([dev(), dev({ id: 2, name: 'Second', uniqueId: 'sp2' })]);
		const rows = () => [...r.container.querySelectorAll('.dtable > tbody > tr')];
		const pencil = (name: string) => r.getByRole('button', { name: `Edit ${name}` });
		await fireEvent.click(pencil('Kala phone'));
		expect(rows()[0]).toHaveClass('km-open');
		expect(rows()[1]).toContainElement(r.getByTestId('phone-save'));
		await fireEvent.click(pencil('Second'));
		expect(rows()[2]).toContainElement(r.getByTestId('phone-save'));
		await fireEvent.click(pencil('Second'));
		expect(r.queryByTestId('phone-save')).toBeNull();
		await fireEvent.click(r.getByRole('button', { name: 'Set up Kala phone' }));
		expect(r.getByTestId('phone-created-uid')).toHaveTextContent('kp1');
	});

	it('a save reloads the data', async () => {
		vi.mocked(invalidateAll).mockClear();
		const r = draw([dev()]);
		await fireEvent.click(r.getByRole('button', { name: 'Edit Kala phone' }));
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Renamed' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(invalidateAll).toHaveBeenCalledOnce());
		expect(fetch).toHaveBeenCalledWith(
			'/api/devices/1/phone',
			expect.objectContaining({ method: 'PATCH' })
		);
	});
});

describe('Devices page: a hidden device', () => {
	it('stands muted at the end of its section, says so, and still leads to its page', () => {
		const { container } = draw([dev(), dev({ id: 2, name: 'Second' })], {
			looks: { 'osmand:1': { hidden: true } }
		});
		const [first, last] = lines(container);
		expect(first).toHaveTextContent('Second');
		expect(last).toHaveClass('put-away');
		// Tailwind's class of that name would take the line off the page.
		expect(last).not.toHaveClass('hidden');
		expect(last).toHaveTextContent('visibility_offHidden');
		expect(last.querySelector('a')).toHaveAttribute('href', '/settings/devices/osmand:1');
	});
});
