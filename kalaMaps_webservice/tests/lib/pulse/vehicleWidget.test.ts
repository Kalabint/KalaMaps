import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import Vehicle from '$lib/components/pulse/widgets/Vehicle.svelte';
import type { PulseWidgetCtx } from '$lib/components/pulse/types';

// VehiclePanel fetches /api/vehicle in an effect over its props. The page rebuilds ctx on every
// hover, day pick and live fix; those must not reach the effect.

const ctxOf = (o: Partial<PulseWidgetCtx> = {}): PulseWidgetCtx => ({
	device: { key: 'srv:1', name: 'Car' },
	tz: 'UTC',
	range: 7,
	days: ['2026-12-06', '2026-12-07', '2026-12-08'],
	byDay: [],
	todayLabel: '2026-12-08',
	day: '2026-12-08',
	isToday: true,
	nowMs: 1,
	lastFixMs: null,
	detail: null,
	routine: null,
	series: [],
	liveExtra: [],
	hoverTrip: null,
	selectDay: () => {},
	setHoverTrip: () => {},
	...o
});

const fetchMock = vi.fn();
const vehicleCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/vehicle'));

beforeEach(() => {
	fetchMock.mockReset();
	fetchMock.mockResolvedValue({
		ok: true,
		json: async () => ({ obd: false, unit: null, days: [], refuels: [], latest: null })
	});
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const settle = async () => {
	for (let i = 0; i < 4; i++) await tick();
};

describe('Vehicle widget', () => {
	it('fetches once, and not again when ctx changes but device and range do not', async () => {
		const { rerender } = render(Vehicle, { ctx: ctxOf() });
		await settle();
		expect(vehicleCalls()).toHaveLength(1);

		await rerender({ ctx: ctxOf({ nowMs: 2 }) });
		await rerender({ ctx: ctxOf({ day: '2026-12-07', isToday: false }) });
		await rerender({ ctx: ctxOf({ hoverTrip: { day: 'x' } as never, liveExtra: [[1, 2]] }) });
		await settle();
		expect(vehicleCalls()).toHaveLength(1);
	});
	it('fetches again for another device or range', async () => {
		const { rerender } = render(Vehicle, { ctx: ctxOf() });
		await settle();
		await rerender({ ctx: ctxOf({ device: { key: 'srv:2', name: 'Other' } }) });
		await settle();
		expect(vehicleCalls()).toHaveLength(2);
		await rerender({ ctx: ctxOf({ device: { key: 'srv:2', name: 'Other' }, days: ['2026-12-08'] }) });
		await settle();
		expect(vehicleCalls()).toHaveLength(3);
	});
	it('mounts nothing while there are no days', async () => {
		render(Vehicle, { ctx: ctxOf({ days: [] }) });
		await settle();
		expect(vehicleCalls()).toHaveLength(0);
	});
});
