import { describe, it, expect } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

import DeviceMultiSelect from '../../../src/lib/components/DeviceMultiSelect.svelte';

const field = (c: HTMLElement) => c.querySelector('.field') as HTMLElement;
const chips = (c: HTMLElement) =>
	[...c.querySelectorAll('.chip')].map((e) => e.firstChild?.textContent?.trim() ?? '');
const open = async (c: HTMLElement) => {
	await fireEvent.click(field(c));
	await waitFor(() => expect(c.querySelector('.panel')).toBeTruthy());
	return c.querySelector('.filter') as HTMLInputElement;
};
const opt = (c: HTMLElement, text: string) =>
	[...c.querySelectorAll('.opt')].find((o) => o.textContent?.includes(text)) as HTMLElement;

describe('DeviceMultiSelect (on the shared MultiSelect)', () => {
	const devices = [
		{ id: 1, name: 'Kala phone', disabled: false },
		{ id: 52, name: 'Bus 52', disabled: true },
		{ id: 7, name: 'Bike', disabled: false }
	];

	it('posts the selection as deviceIds hidden inputs, in the order ticked', async () => {
		const { container } = render(DeviceMultiSelect, { devices, selected: [7] });
		const hidden = () =>
			[...container.querySelectorAll('input[type=hidden][name=deviceIds]')].map(
				(i) => (i as HTMLInputElement).value
			);
		expect(hidden()).toEqual(['7']);
		await open(container);
		await fireEvent.click(opt(container, 'Kala phone'));
		expect(hidden()).toEqual(['7', '1']);
	});

	it('finds a device by its number and acts All on the filtered list', async () => {
		const { container } = render(DeviceMultiSelect, { devices, selected: [] });
		const filter = await open(container);
		await fireEvent.input(filter, { target: { value: '52' } });
		expect([...container.querySelectorAll('.opt')]).toHaveLength(1);
		await fireEvent.click([...container.querySelectorAll('.pacts button')][0]);
		expect(chips(container)).toEqual(['Bus 52']);
		await fireEvent.input(filter, { target: { value: 'zzz' } });
		expect(container.textContent).toContain('No device matches');
	});
});
