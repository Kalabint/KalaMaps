import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import DeviceSearchRow from '$lib/components/DeviceSearchRow.svelte';

describe('DeviceSearchRow', () => {
	it('has no tick without a handler', () => {
		const r = render(DeviceSearchRow);
		expect(r.queryByRole('checkbox')).toBeNull();
		expect(r.getByRole('searchbox')).toBeInTheDocument();
	});

	it('shows the state it is given and hands the click on', async () => {
		const ontoggle = vi.fn();
		const r = render(DeviceSearchRow, { props: { ontoggle, indeterminate: true } });
		const tick = r.getByRole('checkbox') as HTMLInputElement;
		expect(tick.indeterminate).toBe(true);
		expect(tick).toHaveAttribute('title', 'Tick the devices shown');
		await fireEvent.click(tick);
		expect(ontoggle).toHaveBeenCalledOnce();
		await r.rerender({ ontoggle, checked: true, indeterminate: false, disabled: true });
		expect(tick.checked).toBe(true);
		expect(tick.disabled).toBe(true);
		expect(tick).toHaveAttribute('title', 'Untick the devices shown');
	});
});
