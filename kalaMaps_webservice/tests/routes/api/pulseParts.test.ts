import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/server/pulseScope', () => ({ resolvePulseScope: vi.fn() }));
vi.mock('$lib/server/storage/pulse', async (orig) => ({
	...(await orig<typeof import('$lib/server/storage/pulse')>()),
	queryPulseDays: vi.fn(),
	queryPulseTrips: vi.fn(),
	queryPulseSeries: vi.fn(),
	queryPulseTail: vi.fn(),
	queryPulseCellDiscovery: vi.fn(),
	queryPulseSpeedBands: vi.fn()
}));

import { resolvePulseScope } from '$lib/server/pulseScope';
import * as pulse from '$lib/server/storage/pulse';
import { GET } from '../../../src/routes/(protected)/api/pulse/+server';

const bands = [{ label: '0-5', seconds: 10 }];
const cells = { newToday: 1, newThisWeek: 2, newLastWeek: 3, totalEver: 4 };

/* eslint-disable @typescript-eslint/no-explicit-any */
const call = (qs: string) =>
	GET({
		locals: { user: { id: 1, isAdmin: true } },
		url: new URL(`http://localhost/api/pulse?${qs}`)
	} as any) as Promise<Response>;

const status = async (p: Promise<Response>) => {
	try {
		return (await p).status;
	} catch (e) {
		return (e as { status: number }).status;
	}
};

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(resolvePulseScope).mockResolvedValue([{ serverId: 'srv', deviceId: 1 }] as any);
	vi.mocked(pulse.queryPulseDays).mockResolvedValue([]);
	vi.mocked(pulse.queryPulseTrips).mockResolvedValue([] as any);
	vi.mocked(pulse.queryPulseSeries).mockResolvedValue([] as any);
	vi.mocked(pulse.queryPulseTail).mockResolvedValue([] as any);
	vi.mocked(pulse.queryPulseSpeedBands).mockResolvedValue(bands as any);
	vi.mocked(pulse.queryPulseCellDiscovery).mockResolvedValue(cells as any);
});

describe('GET /api/pulse parts', () => {
	it('reads both parts when the param is absent', async () => {
		const body = await (await call('device=srv:1&tz=UTC')).json();
		expect(pulse.queryPulseSpeedBands).toHaveBeenCalledOnce();
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
		expect(body.detail.speedBands).toEqual(bands);
		expect(body.detail.cellDiscovery).toEqual(cells);
	});
	it('reads only the named part; the other is null and not queried', async () => {
		const body = await (await call('device=srv:1&tz=UTC&parts=cellDiscovery')).json();
		expect(pulse.queryPulseSpeedBands).not.toHaveBeenCalled();
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
		expect(body.detail.speedBands).toBeNull();
		expect(body.detail.cellDiscovery).toEqual(cells);
	});
	it('an empty list means neither, and trips, series and tail still load', async () => {
		const body = await (await call('device=srv:1&tz=UTC&parts=')).json();
		expect(pulse.queryPulseSpeedBands).not.toHaveBeenCalled();
		expect(pulse.queryPulseCellDiscovery).not.toHaveBeenCalled();
		expect(body.detail).toMatchObject({ speedBands: null, cellDiscovery: null });
		expect(pulse.queryPulseTrips).toHaveBeenCalledOnce();
		expect(pulse.queryPulseSeries).toHaveBeenCalledOnce();
		expect(pulse.queryPulseTail).toHaveBeenCalledOnce();
	});
	it('takes both names in a list', async () => {
		await call('device=srv:1&tz=UTC&parts=speedBands,cellDiscovery');
		expect(pulse.queryPulseSpeedBands).toHaveBeenCalledOnce();
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
	});
	it('400s an unknown name without querying anything', async () => {
		expect(await status(call('device=srv:1&tz=UTC&parts=speedBands,bogus'))).toBe(400);
		expect(pulse.queryPulseTrips).not.toHaveBeenCalled();
		expect(resolvePulseScope).not.toHaveBeenCalled();
	});
});
