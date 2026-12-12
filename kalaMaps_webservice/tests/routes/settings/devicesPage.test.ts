import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';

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
const page = (isAdmin: boolean, devices: unknown[]) =>
	({
	isAdmin,
	devices,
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
