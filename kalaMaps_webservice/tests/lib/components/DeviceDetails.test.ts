import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

import DeviceDetails from '$lib/components/devices/DeviceDetails.svelte';

const props = {
	serverId: 's',
	deviceId: 7,
	values: { name: 'Rover', category: 'car', model: 'A' },
	edited: ['name' as const],
	synced: true,
	canEdit: true
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('DeviceDetails', () => {
	it('saves a field as it is left, and puts the old value back beside a refusal', async () => {
		const sent = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ message: 'Too long' }, { status: 400 })
		);
		vi.stubGlobal('fetch', sent);
		const r = render(DeviceDetails, props);
		const model = r.getByLabelText('Model') as HTMLInputElement;
		await fireEvent.blur(model);
		expect(sent).not.toHaveBeenCalled();
		model.value = 'B';
		await fireEvent.blur(model);
		expect(sent.mock.calls[0][0]).toBe('/api/devices/7/details');
		expect(JSON.parse(sent.mock.calls[0][1].body as string)).toEqual({ serverId: 's', model: 'B' });
		expect((await r.findByRole('alert')).textContent).toBe('Too long');
		expect(model.value).toBe('A');
	});

	it('gives a changed field back, offered only where there is a sync', async () => {
		const sent = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
		vi.stubGlobal('fetch', sent);
		const r = render(DeviceDetails, props);
		await fireEvent.click(r.getByText('Filled in by the sync again'));
		expect(JSON.parse(sent.mock.calls[0][1].body as string)).toEqual({
			serverId: 's',
			reset: ['name']
		});
		await r.rerender({ synced: false });
		expect(r.queryByText('Filled in by the sync again')).toBeNull();
	});

	it('shows a reader the filled rows without fields', () => {
		const r = render(DeviceDetails, { ...props, canEdit: false });
		expect(r.container.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
		expect([...r.container.querySelectorAll('.kkey')].map((e) => e.textContent)).toEqual([
			'Name',
			'Category',
			'Model'
		]);
		expect(r.getByText('Car')).toBeTruthy();
	});
});
