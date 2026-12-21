import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';

const ctor = vi.fn();
const refresh = vi.fn();
const destroy = vi.fn();

// The real library draws with Raphael on the DOM; a stub records what the component asks of it.
vi.mock('justgage', () => ({
	default: class {
		constructor(config: Record<string, unknown>) {
			ctor(config);
		}
		refresh = refresh;
		destroy = destroy;
	}
}));

import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';

beforeEach(() => {
	ctor.mockClear();
	refresh.mockClear();
	destroy.mockClear();
	window.innerWidth = 1200;
});

describe('VehicleGauges (replay mode)', () => {
	it('builds both gauges with counter:false so the printed number is written directly', async () => {
		render(VehicleGauges, { speed: 96.4, rpm: 2500, ignition: true });
		await waitFor(() => expect(ctor).toHaveBeenCalledTimes(2));
		const configs = ctor.mock.calls.map((c) => c[0]);
		expect(configs.map((c) => c.id).sort()).toEqual(['rpm-gauge', 'speed-gauge']);
		for (const c of configs) expect(c.counter).toBe(false);
		expect(configs.find((c) => c.id === 'speed-gauge')?.value).toBe(96);
	});

	it('refreshes with the new rounded value on change, not on an unchanged one', async () => {
		const { rerender } = render(VehicleGauges, { speed: 96.4, rpm: 2500, ignition: true });
		await waitFor(() => expect(ctor).toHaveBeenCalledTimes(2));
		await rerender({ speed: 96.2 }); // rounds to the same 96
		expect(refresh).not.toHaveBeenCalled();
		await rerender({ speed: 97.6 });
		await waitFor(() => expect(refresh).toHaveBeenCalledWith(98));
		expect(refresh).toHaveBeenCalledTimes(1);
	});
});
