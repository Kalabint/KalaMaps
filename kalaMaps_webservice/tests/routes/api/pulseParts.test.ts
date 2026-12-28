import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/server/pulseScope', () => ({ resolvePulseScope: vi.fn() }));
vi.mock('$lib/server/storage/pulse', async (orig) => ({
	...(await orig<typeof import('$lib/server/storage/pulse')>()),
	queryPulseTail: vi.fn(),
	queryPulseCellDiscovery: vi.fn()
}));
vi.mock('$lib/server/storage/keptTrips', () => ({
	queryKeptPulse: vi.fn(),
	queryKeptFleet: vi.fn()
}));

import { resolvePulseScope } from '$lib/server/pulseScope';
import * as pulse from '$lib/server/storage/pulse';
import * as kept from '$lib/server/storage/keptTrips';
import { GET } from '../../../src/routes/(protected)/api/pulse/+server';

const bands = [{ label: '0-5', seconds: 10 }];
const figures = { byDay: [], trips: [], series: [], speedBands: bands };
const cells = { newToday: 1, newRange: 2, prevRange: 3, totalEver: 4 };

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
	vi.mocked(kept.queryKeptFleet).mockResolvedValue([]);
	vi.mocked(kept.queryKeptPulse).mockResolvedValue(figures);
	vi.mocked(pulse.queryPulseTail).mockResolvedValue([] as any);
	vi.mocked(pulse.queryPulseCellDiscovery).mockResolvedValue(cells as any);
});

describe('GET /api/pulse parts', () => {
	it('sends both parts when the param is absent', async () => {
		const body = await (await call('device=srv:1&tz=UTC')).json();
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
		expect(body.detail.speedBands).toEqual(bands);
		expect(body.detail.cellDiscovery).toEqual(cells);
	});
	it('sends only the named part; the other is null', async () => {
		const body = await (await call('device=srv:1&tz=UTC&parts=cellDiscovery')).json();
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
		expect(body.detail.speedBands).toBeNull();
		expect(body.detail.cellDiscovery).toEqual(cells);
	});
	it('an empty list means neither, and trips, series and tail still load', async () => {
		const body = await (await call('device=srv:1&tz=UTC&parts=')).json();
		expect(pulse.queryPulseCellDiscovery).not.toHaveBeenCalled();
		expect(body.detail).toMatchObject({
			trips: [],
			series: [],
			speedBands: null,
			cellDiscovery: null
		});
		expect(pulse.queryPulseTail).toHaveBeenCalledOnce();
	});
	it('takes both names in a list', async () => {
		const body = await (await call('device=srv:1&tz=UTC&parts=speedBands,cellDiscovery')).json();
		expect(body.detail.speedBands).toEqual(bands);
		expect(pulse.queryPulseCellDiscovery).toHaveBeenCalledOnce();
	});
	it('400s an unknown name without querying anything', async () => {
		expect(await status(call('device=srv:1&tz=UTC&parts=speedBands,bogus'))).toBe(400);
		expect(kept.queryKeptPulse).not.toHaveBeenCalled();
		expect(resolvePulseScope).not.toHaveBeenCalled();
	});
});

describe('GET /api/pulse day read', () => {
	const day = { serverId: 'srv', deviceId: 1, day: '2026-09-02', distanceM: 10, rows: 2 };

	it('reads the list of all devices without `device`, and sends no movingS or trips', async () => {
		vi.mocked(kept.queryKeptFleet).mockResolvedValue([{ ...day, lastFixMs: 5 }]);
		const body = await (await call('tz=UTC')).json();
		expect(kept.queryKeptFleet).toHaveBeenCalledOnce();
		expect(kept.queryKeptPulse).not.toHaveBeenCalled();
		expect(Object.keys(body.devices[0].byDay[0]).sort()).toEqual([
			'day',
			'deviceId',
			'distanceM',
			'lastFixMs',
			'rows',
			'serverId'
		]);
		expect(body.detail).toBeNull();
	});

	it("takes the days from the device's own figures with `device`", async () => {
		vi.mocked(kept.queryKeptPulse).mockResolvedValue({
			...figures,
			byDay: [{ ...day, lastFixMs: 5, movingS: 3, trips: 1 }]
		});
		const body = await (await call('device=srv:1&tz=UTC')).json();
		expect(kept.queryKeptFleet).not.toHaveBeenCalled();
		expect(body.devices[0].byDay[0]).toMatchObject({ movingS: 3, trips: 1 });
	});
});
