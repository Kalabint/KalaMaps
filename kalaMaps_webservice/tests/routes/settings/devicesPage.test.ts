import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { openQuestion } from '$lib/confirm/store';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.stubGlobal(
	'fetch',
	vi.fn().mockResolvedValue(new Response(JSON.stringify({ devices: [] }), { status: 200 }))
);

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
	it('a phone has no Traccar fetch link; an admin gets the Edit link to Connections', () => {
		const { container } = render(DevicesPage, { data: page(true, [dev({})]) });
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		const edit = container.querySelector('a[title="Edit name and identifier"]');
		expect(edit?.getAttribute('href')).toBe('/settings/connections?edit=1#phone');
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe(
			'Identifier the phone sends'
		);
	});

	it('a non-admin gets neither icon on a phone row', () => {
		const { container } = render(DevicesPage, { data: page(false, [dev({})]) });
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		expect(container.querySelector('a[title="Edit name and identifier"]')).toBeNull();
	});

	it.each(['osm', 'sim'])('a %s row has no fetch link, no edit icon, generic identifier title', (source) => {
		const { container } = render(DevicesPage, {
			data: page(true, [dev({ serverId: source, source })])
		});
		expect(container.querySelector('a[href*="/settings/services/loader"]')).toBeNull();
		expect(container.querySelector('a[title="Edit name and identifier"]')).toBeNull();
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe('Identifier');
	});

	it('a Traccar row is unchanged: fetch link, Traccar identifier title, no Edit link', () => {
		const { container } = render(DevicesPage, { data: page(true, [TRACCAR]) });
		expect(
			container.querySelector('a[href="/settings/services/loader?fetch=1#fetch"]')
		).not.toBeNull();
		expect(container.querySelector('.dev-uid')?.getAttribute('title')).toBe('Identifier in Traccar');
		expect(container.querySelector('a[title="Edit name and identifier"]')).toBeNull();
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

	it('Delete opens a held danger question with the export downloads before it', async () => {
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
		expect(q?.links?.map((l) => l.label)).toEqual(['Download GPX', 'Download CSV']);
		expect(q?.links?.[0]?.href).toBe('/api/devices/1/export?serverId=tc&format=gpx');
		expect(q?.links?.[1]?.href).toBe('/api/devices/1/export?serverId=tc&format=csv');
		q?.answer(false);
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
		vi.mocked(fetch).mockResolvedValue(
			new Response(JSON.stringify({ ok: true, purge: 'pending' }), { status: 200 })
		);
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
		vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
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
		vi.mocked(fetch).mockResolvedValue(
			new Response(JSON.stringify({ message: 'Device is still being removed' }), { status: 409 })
		);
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
