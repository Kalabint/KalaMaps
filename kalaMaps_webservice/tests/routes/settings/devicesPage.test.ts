import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { openQuestion } from '$lib/confirm/store';
import { invalidateAll } from '$app/navigation';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.stubGlobal(
	'fetch',
	vi.fn().mockResolvedValue(new Response(JSON.stringify({ devices: [] }), { status: 200 }))
);

/** The page reads its import files when it is drawn; `files` answers that read. */
let files: unknown[] = [];
const answers = (other: () => Response) =>
	vi.mocked(fetch).mockImplementation(async (url) =>
		String(url) === '/api/devices/import/files' ? new Response(JSON.stringify({ files })) : other()
	);
answers(() => new Response(JSON.stringify({ devices: [] })));

import DevicesPage from '../../../src/routes/(protected)/settings/devices/+page.svelte';

const dev = (over: Record<string, unknown>) => ({
	serverId: 'osmand',
	id: 1,
	name: 'Kala phone',
	disabled: false,
	lastFixtime: null,
	uniqueId: 'kp1',
	h3: false,
	coverage: 'window',
	coverageDays: 180,
	dismissable: false,
	source: 'osmand',
	...over
});
const page = (isAdmin: boolean, devices: unknown[], deleted: unknown[] = []) =>
	({
	isAdmin,
	devices,
	deleted,
	serverNames: {},
	windowDays: 180,
	optInAllowed: { h3: true }
} as never);
const TRACCAR = dev({ serverId: 'tc', id: 1, name: 'Car', uniqueId: 'car-1', source: 'traccar' });

describe('Devices page: phone rows', () => {
	it('a phone has no Traccar fetch link; an admin gets the Edit button', () => {
		const { container } = render(DevicesPage, { data: page(true, [dev({})]) });
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		const edit = container.querySelector('button[title="Edit name and identifier"]');
		expect(edit).toHaveAttribute('aria-expanded', 'false');
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe(
			'Identifier the phone sends'
		);
	});

	it('a non-admin gets neither icon on a phone row', () => {
		const { container } = render(DevicesPage, { data: page(false, [dev({})]) });
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		expect(container.querySelector('[title="Edit name and identifier"]')).toBeNull();
	});

	it.each(['osm', 'sim'])('a %s row has no fetch link, no edit icon, generic identifier title', (source) => {
		const { container } = render(DevicesPage, {
			data: page(true, [dev({ serverId: source, source })])
		});
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		expect(container.querySelector('[title="Edit name and identifier"]')).toBeNull();
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe('Identifier');
	});

	it('a Traccar row is unchanged: fetch link, Traccar identifier title, no Edit link', () => {
		const { container } = render(DevicesPage, { data: page(true, [TRACCAR]) });
		expect(
			container.querySelector('a[href="/settings/services/loader?fetch=1#fetch"]')
		).not.toBeNull();
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe('Identifier in Traccar');
		expect(container.querySelector('[title="Edit name and identifier"]')).toBeNull();
	});
});

describe('Devices page: Setup and last fix', () => {
	it('the actions are one group, each with a name for screen readers and a tooltip', () => {
		const r = render(DevicesPage, { data: page(true, [dev({ dismissable: true })]) });
		const acts = [...r.getByRole('group', { name: 'Actions for Kala phone' }).children];
		expect(acts.map((b) => b.getAttribute('aria-label'))).toEqual(
			['Set up', 'Edit', 'Import tracks into', 'Dismiss', 'Delete'].map((w) => `${w} Kala phone`)
		);
		for (const b of acts) expect(b.getAttribute('title')).toBeTruthy();
	});

	const setup = (c: HTMLElement) => c.querySelector('[aria-label="Set up Kala phone"]');

	it('Setup opens the QR card under the row, a second click closes it', async () => {
		const r = render(DevicesPage, { data: page(true, [dev({})]) });
		await fireEvent.click(setup(r.container)!);
		expect(r.getByTestId('phone-created-uid')).toHaveTextContent('kp1');
		expect(r.getByTestId('phone-qr').querySelector('svg')).not.toBeNull();
		await fireEvent.click(setup(r.container)!);
		expect(r.queryByTestId('phone-created')).toBeNull();
	});

	it('Setup is for a phone with an identifier, and for admins', () => {
		for (const [admin, d] of [
			[true, TRACCAR],
			[true, dev({ uniqueId: undefined })],
			[false, dev({})]
		] as const) {
			const r = render(DevicesPage, { data: page(admin, [d]) });
			expect(r.container.querySelector('[aria-label^="Set up"]')).toBeNull();
			r.unmount();
		}
	});

	it("every source says when it was last heard of; Traccar's date is a contact", () => {
		const at = new Date(Date.now() - 3 * 3600_000).toISOString();
		const text = (d: unknown) => render(DevicesPage, { data: page(true, [d]) }).container;
		expect(text(dev({ lastFixtime: at }))).toHaveTextContent('last fix 3h ago');
		expect(text(dev({ source: 'import', lastFixtime: at }))).toHaveTextContent('last fix 3h ago');
		expect(text({ ...TRACCAR, lastFixtime: at })).toHaveTextContent('seen 3h ago');
		expect(text(dev({}))).toHaveTextContent('no fix yet');
	});
});

describe('Devices page: delete (admin only)', () => {
	const marker = (over: Record<string, unknown> = {}) => ({
		serverId: 'tc',
		deviceId: 4,
		uniqueId: 'car-4',
		deletedAt: '2026-12-14T09:00:00.000Z',
		deletedBy: 'ana',
		purgedAt: null,
		...over
	});

	it('an admin row has the Delete button; a non-admin has neither it nor the section', () => {
		const { container } = render(DevicesPage, {
			data: page(true, [TRACCAR], [marker({ purgedAt: '2026-12-14T09:05:00.000Z' })])
		});
		expect(container.querySelector('button.dev-delete')).not.toBeNull();
		expect(container.querySelector('.deleted-blk')).not.toBeNull();
	});

	it('no Delete button for a non-admin, and the section stays hidden', () => {
		const { container } = render(DevicesPage, {
			data: page(false, [dev({})], [marker()])
		});
		expect(container.querySelector('button.dev-delete')).toBeNull();
		expect(container.querySelector('.deleted-blk')).toBeNull();
	});

	it('Delete opens a held danger question with the export before it', async () => {
		const { container } = render(DevicesPage, { data: page(true, [TRACCAR]) });
		await fireEvent.click(container.querySelector('button.dev-delete')!);
		const q = get(openQuestion);
		expect(q?.title).toBe('Delete “Car”?');
		expect(q?.confirm).toBe('Delete');
		expect(q?.danger).toBe(true);
		expect(q?.holdSeconds).toBe(5);
		expect(q?.body).toContain('thinned positions');
		expect(q?.body).toContain('cannot be undone');
		// the owner's order: export first, then the destructive delete
		expect(q?.linksTitle).toBe('Export');
		expect(q?.links).toEqual([
			{ label: 'All positions', href: '/api/devices/1/export?serverId=tc&points=all' },
			{ label: 'Thinned', href: '/api/devices/1/export?serverId=tc&points=thinned' }
		]);
		q?.answer(false);
	});

	it('the export line: how many positions each holds, and from when they are missing', async () => {
		answers(
			() =>
				new Response(
					JSON.stringify({
						all: { n: 2_100_000, kind: 'estimate' },
						thinned: { n: 150_000, kind: 'atLeast' },
						gaps: [{ from: null, to: '2024-03-12T12:00:00Z' }]
					})
				)
		);
		const { container } = render(DevicesPage, { data: page(true, [TRACCAR]) });
		await fireEvent.click(container.querySelector('button.dev-delete')!);
		expect(await get(openQuestion)?.note).toBe(
			'All positions: about 2.1 M. Thinned: at least 150 k. Before 12.03.2024 only thinned ' +
				'positions are stored: there the points lie further apart.'
		);
		get(openQuestion)?.answer(false);
		answers(() => new Response(JSON.stringify({ devices: [] })));
	});

	it('a Traccar delete question says the device stays out of the sync; a phone says nothing about it', async () => {
		const traccar = render(DevicesPage, { data: page(true, [TRACCAR]) });
		await fireEvent.click(traccar.container.querySelector('button.dev-delete')!);
		expect(get(openQuestion)?.body).toContain('stays out of the sync');
		get(openQuestion)?.answer(false);

		const phone = render(DevicesPage, { data: page(true, [dev({})]) });
		await fireEvent.click(phone.container.querySelector('button.dev-delete')!);
		expect(get(openQuestion)?.body).not.toContain('sync');
		get(openQuestion)?.answer(false);
	});

	it('a successful delete posts the serverId and leaves the background-purge note', async () => {
		answers(() => new Response(JSON.stringify({ ok: true, purge: 'pending' }), { status: 200 }));
		const { container } = render(DevicesPage, { data: page(true, [TRACCAR]) });
		await fireEvent.click(container.querySelector('button.dev-delete')!);
		get(openQuestion)?.answer(true);
		await vi.waitFor(() =>
			expect(fetch).toHaveBeenCalledWith(
				'/api/devices/1',
				expect.objectContaining({
					method: 'DELETE',
					body: JSON.stringify({ serverId: 'tc' })
				})
			)
		);
		await tick();
		expect(container.querySelector('.notice')?.textContent).toContain(
			'positions are being removed in the background'
		);
	});

	it('the section lists the marker with its state, and Undo waits for the purge', async () => {
		const { container } = render(DevicesPage, {
			data: page(true, [], [marker(), marker({ deviceId: 5, uniqueId: null, purgedAt: '2026-12-14T09:05:00.000Z' })])
		});
		expect(container.querySelector('.deleted-blk')?.querySelector('summary')?.textContent).toContain(
			'Deleted devices'
		);
		const rows = [...container.querySelectorAll('.deleted-list li')];
		expect(rows).toHaveLength(2);
		// identifier (Traccar id, else the device number), when and by whom, state
		expect(rows[0].querySelector('.dev-name')?.textContent).toBe('car-4');
		expect(rows[0].querySelector('.del-when')?.textContent).toContain('by ana');
		expect(rows[0].querySelector('.del-state')?.textContent).toBe('Removing positions');
		expect(rows[1].querySelector('.dev-name')?.textContent).toBe('Device #5');
		expect(rows[1].querySelector('.del-state')?.textContent).toBe('Removed');
		// Undo is enabled only once the purge stamped
		const undo = rows.map((r) => r.querySelector('.undo-del') as HTMLButtonElement);
		expect(undo[0].disabled).toBe(true);
		expect(undo[1].disabled).toBe(false);
	});

	it('Undo lifts the marker, and a refusal shows its text on the row', async () => {
		const lifted = render(DevicesPage, {
			data: page(true, [], [marker({ purgedAt: '2026-12-14T09:05:00.000Z' })])
		});
		answers(() => new Response(JSON.stringify({ ok: true }), { status: 200 }));
		await fireEvent.click(lifted.container.querySelector('.undo-del')!);
		await vi.waitFor(() =>
			expect(fetch).toHaveBeenCalledWith(
				'/api/devices/deleted/tc/4',
				expect.objectContaining({ method: 'DELETE' })
			)
		);
		await tick();
		expect(lifted.container.querySelector('.del-err')).toBeNull();

		const refused = render(DevicesPage, {
			data: page(true, [], [marker({ purgedAt: '2026-12-14T09:05:00.000Z' })])
		});
		answers(() => new Response(JSON.stringify({ message: 'Device is still being removed' }), { status: 409 }));
		await fireEvent.click(refused.container.querySelector('.undo-del')!);
		await vi.waitFor(() =>
			expect(refused.container.querySelector('.del-err')?.textContent).toBe(
				'Device is still being removed'
			)
		);
	});
});

describe('Devices page: a linked ?device=', () => {
	const rows = [dev({ serverId: 'tc', id: 1, name: 'Car' }), dev({ serverId: 'tc', id: 2, name: 'Bike' })];
	const arrive = (qs: string) => history.replaceState(null, '', `/settings/devices${qs}`);
	const scrolled = vi.fn();
	Element.prototype.scrollIntoView = scrolled;

	it('marks and scrolls to the named row', async () => {
		scrolled.mockClear();
		arrive('?device=tc%3A2');
		const { container } = render(DevicesPage, { data: page(true, rows) });
		await tick();
		await tick();
		const marked = container.querySelectorAll('tr.asked');
		expect(marked.length).toBe(1);
		expect(marked[0].textContent).toContain('Bike');
		expect(scrolled).toHaveBeenCalledTimes(1);
		expect(scrolled.mock.contexts[0]).toBe(marked[0]);
	});

	it.each(['?device=tc%3A99', '?device=zz%3A1', '?device=nonsense', ''])(
		'does nothing for %s',
		async (qs) => {
			scrolled.mockClear();
			arrive(qs);
			const { container } = render(DevicesPage, { data: page(true, rows) });
			await tick();
			await tick();
			expect(container.querySelector('tr.asked')).toBeNull();
			expect(scrolled).not.toHaveBeenCalled();
		}
	);
});

describe('Devices page: the phone card under its row', () => {
	const PHONES = [dev({}), dev({ id: 2, name: 'Second', uniqueId: 'sp2' })];
	const draw = (devices = PHONES) => render(DevicesPage, { data: page(true, devices) });
	const rows = (c: HTMLElement) => [...c.querySelectorAll('.dtable > tbody > tr')];
	const pencil = (r: ReturnType<typeof draw>, name: string) =>
		r.getByRole('button', { name: `Edit ${name}` });

	it('opens under its own row, moves to another, closes on a second click', async () => {
		const r = draw();
		await fireEvent.click(pencil(r, 'Kala phone'));
		expect(rows(r.container)).toHaveLength(3);
		expect(rows(r.container)[0]).toHaveClass('km-open');
		expect(rows(r.container)[1].querySelector('td')).toHaveAttribute('colspan', '4');
		expect(rows(r.container)[1]).toContainElement(r.getByTestId('phone-save'));
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
		await fireEvent.click(pencil(r, 'Second'));
		expect(rows(r.container)[2]).toContainElement(r.getByTestId('phone-save'));
		expect(rows(r.container)[0]).not.toHaveClass('km-open');
		expect((r.getByTestId('phone-uid') as HTMLInputElement).value).toBe('sp2');
		await fireEvent.click(pencil(r, 'Second'));
		expect(r.queryByTestId('phone-save')).toBeNull();
		expect(rows(r.container)).toHaveLength(2);
	});

	it('a save reloads the data, and the list then shows the new name', async () => {
		vi.mocked(invalidateAll).mockClear();
		const r = draw();
		await fireEvent.click(pencil(r, 'Kala phone'));
		vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Renamed' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(invalidateAll).toHaveBeenCalledOnce());
		expect(fetch).toHaveBeenCalledWith('/api/devices/1/phone', expect.objectContaining({ method: 'PATCH' }));
		expect(r.queryByTestId('phone-save')).toBeNull();
		await r.rerender({ data: page(true, [dev({ name: 'Renamed' }), PHONES[1]]) });
		expect(rows(r.container)[0]).toHaveTextContent('Renamed');
	});

	it('a new identifier shows the setup under the same row, with the saved QR settings', async () => {
		const r = render(DevicesPage, {
			data: { ...(page(true, PHONES) as object), qrParams: { interval: 60 } } as never
		});
		await fireEvent.click(pencil(r, 'Second'));
		vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'fresh' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.getByTestId('phone-created')).toBeInTheDocument());
		expect(rows(r.container)[2]).toContainElement(r.getByTestId('phone-created'));
		expect(r.getByTestId('phone-created-url')).toHaveTextContent(`${location.origin}/api/osmand`);
	});

	it('a data refresh keeps the card and what is typed', async () => {
		const r = draw();
		await fireEvent.click(pencil(r, 'Second'));
		const input = r.getByTestId('phone-name') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: 'half typed' } });
		await r.rerender({ data: page(true, [dev({ lastFixtime: null }), { ...PHONES[1] }]) });
		expect(r.getByTestId('phone-name')).toBe(input);
		expect(input.value).toBe('half typed');
		expect(rows(r.container)[2]).toContainElement(input);
	});
});

describe('Devices page: the import files', () => {
	const file = (id: number, status: string, deviceId = 1) => ({
		id,
		serverId: 'tc',
		deviceId,
		deviceName: 'Car',
		name: `walk-${id}.gpx`,
		kind: 'gpx',
		size: 100,
		status,
		progress: 0,
		error: null,
		loaded: status === 'loaded',
		createdAt: Date.UTC(2026, 11, 1, 10),
		uploadedBy: null,
		content: {}
	});
	const draw = async (list: unknown[], isAdmin = true) => {
		files = list;
		const r = render(DevicesPage, { data: page(isAdmin, [TRACCAR]) });
		if (isAdmin && list.length) await r.findByText(/Imported files/);
		else await new Promise((res) => setTimeout(res));
		return r;
	};
	const box = (c: HTMLElement) => c.querySelector<HTMLDetailsElement>('details.fl-box');

	it.each(['checked', 'failed', 'checking', 'loading'])(
		'are there with the panel closed, open while one is %s',
		async (status) => {
			const r = await draw([file(1, 'loaded'), file(2, status)]);
			expect(r.container.querySelector('.imp')).toBeNull();
			expect(box(r.container)).toHaveProperty('open', true);
			expect(r.container).toHaveTextContent('walk-2.gpx');
			r.unmount();
		}
	);

	it('fold to one line when nothing waits, and are listed once with the panel open', async () => {
		const r = await draw([file(1, 'loaded'), file(2, 'removed', 9)]);
		expect(box(r.container)).toHaveProperty('open', false);
		expect(box(r.container)?.querySelector('summary')).toHaveTextContent('Imported files, 2');
		await fireEvent.click(r.getByRole('button', { name: 'Import tracks into Car' }));
		expect(r.container.querySelectorAll('details.fl-box')).toHaveLength(1);
		// opened from one device's row: its files, unfolded
		expect(box(r.container)).toHaveProperty('open', true);
		expect(box(r.container)?.querySelector('summary')).toHaveTextContent('Imported files, 1');
	});

	it('nothing without files, and nothing for a non-admin', async () => {
		expect(box((await draw([])).container)).toBeNull();
		expect(box((await draw([file(1, 'checked')], false)).container)).toBeNull();
	});
});

describe('Devices page: ticked devices', () => {
	const car = (id: number, name: string, over: Record<string, unknown> = {}) =>
		dev({ serverId: 'tc', id, name, uniqueId: `c${id}`, source: 'traccar', ...over });
	const CARS = [car(1, 'Alpha'), car(2, 'Bravo'), car(3, 'Delta', { coverage: 'all' })];
	const draw = (isAdmin = true, devices: unknown[] = CARS) =>
		render(DevicesPage, { data: page(isAdmin, devices) });
	type Drawn = ReturnType<typeof draw>;
	const tickOf = (r: Drawn, name: string) =>
		r.getByRole('checkbox', { name: `Tick ${name}` }) as HTMLInputElement;
	const line = (r: Drawn) => r.container.querySelector('.bulk-what')?.textContent;
	const press = (r: Drawn, label: string) =>
		fireEvent.click(
			[...r.container.querySelectorAll('.bulk button')].find((b) => b.textContent?.trim() === label)!
		);
	const search = (r: Drawn, value: string) =>
		fireEvent.input(r.getByRole('searchbox'), { target: { value } });

	it('are what the line above speaks of and acts on; none ticked is every one shown', async () => {
		const r = draw();
		expect(line(r)).toBe('All 3 devices');
		expect(r.container.querySelector('.bulk-delete')).toBeNull();
		await fireEvent.click(tickOf(r, 'Alpha'));
		await fireEvent.click(tickOf(r, 'Delta'));
		expect(line(r)).toBe('2 devices ticked');
		expect(r.container.querySelector('.bulk-delete')).not.toBeNull();
		// Delta already has everything
		await press(r, 'Everything');
		expect(get(openQuestion)?.title).toBe('Set History to “Everything” for 1 device?');
		get(openQuestion)?.answer(false);
		await press(r, 'On');
		expect(get(openQuestion)?.title).toBe('Switch Statistics on for 2 devices?');
		get(openQuestion)?.answer(false);
	});

	it('a tick the search hides is not acted on', async () => {
		const r = draw();
		await fireEvent.click(tickOf(r, 'Alpha'));
		await fireEvent.click(tickOf(r, 'Bravo'));
		await search(r, 'bra');
		expect(line(r)).toBe('1 device ticked');
		await fireEvent.click(r.container.querySelector('.bulk-delete')!);
		expect(get(openQuestion)?.items?.map((i) => i.label)).toEqual(['Bravo']);
		get(openQuestion)?.answer(false);
		await search(r, '');
		expect(line(r)).toBe('2 devices ticked');
	});

	it('the head ticks and unticks the devices shown', async () => {
		const r = draw();
		const head = r.getByRole('checkbox', { name: 'Tick or untick all devices shown' }) as HTMLInputElement;
		await fireEvent.click(tickOf(r, 'Alpha'));
		expect(head.indeterminate).toBe(true);
		await fireEvent.click(head);
		expect(line(r)).toBe('3 devices ticked');
		expect(head.checked).toBe(true);
		await fireEvent.click(head);
		expect(line(r)).toBe('All 3 devices');
	});

	it('Delete asks once, deletes one after the other, and what is left stays ticked', async () => {
		const sent: string[] = [];
		vi.mocked(fetch).mockImplementation(async (url) => {
			if (String(url) === '/api/devices/import/files') return new Response('{"files":[]}');
			if (String(url) === '/api/status/progress') return new Response('{"devices":[]}');
			if (String(url).includes('/export/figures')) return new Response('', { status: 500 });
			sent.push(String(url));
			return String(url) === '/api/devices/2'
				? new Response('{"message":"The database is busy"}', { status: 409 })
				: new Response('{}');
		});
		const r = draw();
		await fireEvent.click(r.getByRole('checkbox', { name: 'Tick or untick all devices shown' }));
		await fireEvent.click(r.container.querySelector('.bulk-delete')!);
		const q = get(openQuestion);
		expect(q).toMatchObject({ title: 'Delete 3 devices?', danger: true, holdSeconds: 5 });
		expect(q?.items?.map((i) => i.label)).toEqual(['Alpha', 'Bravo', 'Delta']);
		expect(q?.items?.[0].links?.map((l) => l.href)).toEqual([
			'/api/devices/1/export?serverId=tc&points=all',
			'/api/devices/1/export?serverId=tc&points=thinned'
		]);
		expect(q?.body).toContain('cannot be undone');
		expect(q?.body).toContain('stays out of the sync');
		q?.answer(true);
		await vi.waitFor(() =>
			expect(r.container.querySelector('.notice.warn')).toHaveTextContent(
				'Delete stopped at “Bravo” after 1 of 3: The database is busy'
			)
		);
		expect(sent).toEqual(['/api/devices/1', '/api/devices/2']);
		// the reload leaves Alpha out
		await r.rerender({ data: page(true, CARS.slice(1)) });
		expect(line(r)).toBe('2 devices ticked');
		expect(r.container).toHaveTextContent('“Alpha” is deleted.');
		answers(() => new Response(JSON.stringify({ devices: [] })));
	});

	it('are for admins only; the search stays for everyone', () => {
		const r = draw(false);
		expect(r.queryByRole('checkbox', { name: /^Tick/ })).toBeNull();
		expect(r.getByRole('searchbox', { name: 'Search devices' })).toBeInTheDocument();
	});
});

describe('Devices page: History of one device', () => {
	const choose = (c: HTMLElement, label: string) =>
		fireEvent.click(
			[...c.querySelectorAll<HTMLButtonElement>('.seg-btn')].find(
				(b) => b.textContent?.trim() === label
			)!
		);
	const puts = () =>
		vi
			.mocked(fetch)
			.mock.calls.filter(([u]) => String(u).endsWith('/coverage'))
			.map(([, init]) => JSON.parse(String(init?.body)).mode);
	const all = (over: Record<string, unknown> = {}) => dev({ coverage: 'all', ...over });

	it.each([
		['Off', 'disabled'],
		['Last 180 days', 'window']
	])('%s asks, held, and sends only on the yes', async (label, mode) => {
		vi.mocked(fetch).mockClear();
		const r = render(DevicesPage, { data: page(true, [all()]) });
		await choose(r.container, label);
		const q = get(openQuestion)!;
		expect(q).toMatchObject({ danger: true, holdSeconds: 5, confirm: 'Set History' });
		expect(q.title).toContain('Kala phone');
		q.answer(false);
		await tick();
		expect(puts()).toEqual([]);
		await choose(r.container, label);
		get(openQuestion)!.answer(true);
		await waitFor(() => expect(puts()).toEqual([mode]));
	});

	it('Everything stays a plain click', async () => {
		vi.mocked(fetch).mockClear();
		const r = render(DevicesPage, { data: page(true, [dev({ coverage: 'disabled' })]) });
		await choose(r.container, 'Everything');
		expect(get(openQuestion)).toBeNull();
		await waitFor(() => expect(puts()).toEqual(['all']));
	});

	it('promises a reload from Traccar only for a Traccar device', async () => {
		for (const [d, again] of [
			[all(), false],
			[all({ serverId: 'tc', source: 'traccar' }), true]
		] as const) {
			const r = render(DevicesPage, { data: page(true, [d]) });
			await choose(r.container, 'Last 180 days');
			expect(get(openQuestion)!.body.includes('from Traccar')).toBe(again);
			expect(get(openQuestion)!.body.includes('cannot be loaded again')).toBe(!again);
			get(openQuestion)!.answer(false);
			r.unmount();
		}
	});
});

describe('Devices page: History of several devices', () => {
	const traccar = dev({ serverId: 'tc', source: 'traccar', coverage: 'all', name: 'Car' });
	const phone = dev({ coverage: 'all' });
	const asked = async (devices: unknown[], label: string) => {
		const r = render(DevicesPage, { data: page(true, devices) });
		const row = r.getByRole('group', { name: 'History for several devices' });
		const bulk = [...row.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
		await fireEvent.click(bulk);
		const { body } = get(openQuestion)!;
		get(openQuestion)!.answer(false);
		r.unmount();
		return body;
	};

	it.each([
		['Last 180 days', 'cannot be loaded again'],
		['Off', 'refuses what a phone sends']
	])('%s warns only where one is not from Traccar', async (label, warning) => {
		const car2 = { ...traccar, id: 2 };
		const phone2 = { ...phone, id: 2 };
		expect(await asked([traccar, car2], label)).not.toContain(warning);
		const mixed = await asked([traccar, phone], label);
		expect(mixed).toContain(warning);
		expect(mixed).toContain('from Traccar.');
		const phones = await asked([phone, phone2], label);
		expect(phones).toContain(warning);
		expect(phones).not.toContain('from Traccar.');
	});
});
