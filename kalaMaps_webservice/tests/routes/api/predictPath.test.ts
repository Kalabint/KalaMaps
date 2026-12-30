import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The way ahead comes from the drives the caller may see, and from the statistics
// when there are none, or when they cannot be read in time. The database edge and
// the upstream are mocked; authorisation, the query's parameters and the walk run.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));

import { kmQuery, kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { GET } from '../../../src/routes/(protected)/api/predict-path/+server';

const grants = vi.mocked(kmQuery);
const read = vi.mocked(kmQueryLong);
const upstream = vi.fn();

const grant = (server_id: string, device_id: string) =>
	({ rowCount: 1, rows: [{ server_id, device_id }] }) as never;

/** WKB of a line through [lng, lat, s] points, as PostGIS writes it (NDR, Z). */
function wkb(points: number[][]): Buffer {
	const b = Buffer.alloc(9 + 24 * points.length);
	b.writeUInt8(1, 0);
	b.writeUInt32LE(0x80000002, 1);
	b.writeUInt32LE(points.length, 5);
	points.flat().forEach((v, i) => b.writeDoubleLE(v, 9 + 8 * i));
	return b;
}
/** A drive north through 8.5, 47.3 at about 11 m a second. */
const north = () => ({
	serverId: 'alpha',
	deviceId: 7,
	first: 1e9,
	last: 1e9,
	track: wkb(Array.from({ length: 320 }, (_, i) => [8.5, 47.3 + (i - 20) * 0.0001, i - 20]))
});

const Q = '/api/predict-path?lat=47.3&lon=8.5&course=0&speed=40';
function event(path = Q, socket = new EventEmitter()) {
	return {
		locals: { user: { id: 7, isAdmin: false } },
		url: new URL(`http://localhost${path}`),
		platform: { req: { socket } }
	} as never;
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubGlobal('fetch', upstream);
	grants.mockResolvedValue(grant('alpha', '7'));
	upstream.mockImplementation(
		async () => new Response(JSON.stringify({ source: 'statistics', segments: [] }))
	);
});

describe('predict-path', () => {
	it('answers from earlier drives without asking the statistics', async () => {
		read.mockResolvedValue({ rows: [north(), north(), north()] } as never);
		const body = await (await GET(event())).json();
		expect(body).toMatchObject({
			source: 'driven',
			passes: 3,
			branches: [],
			requested_horizon_s: 120,
			complete: true
		});
		expect(Object.keys(body.segments[0]).sort()).toEqual(
			['eta_s', 'heading', 'lat', 'lon', 'share', 'speed_kmh', 't_s'].sort()
		);
		expect(body.horizon_s).toBeGreaterThanOrEqual(120);
		expect(upstream).not.toHaveBeenCalled();
	});

	it('reads the drives of granted devices only', async () => {
		read.mockResolvedValue({ rows: [] } as never);
		// Neither the selection nor the car named opens another device.
		await GET(event(`${Q}&device_ids=alpha:7,beta:9&device=beta:9`));
		expect(read.mock.calls[0][1]!.slice(0, 2)).toEqual([['alpha'], [7]]);
	});

	it('reads nothing for an account without a device', async () => {
		grants.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		await expect(GET(event())).rejects.toMatchObject({ status: 403 });
		expect(read).not.toHaveBeenCalled();
		expect(upstream).not.toHaveBeenCalled();
	});

	it('leaves out what is still under way', async () => {
		read.mockResolvedValue({ rows: [] } as never);
		await GET(event());
		const until = Date.parse(read.mock.calls[0][1]![5] as string);
		expect(Date.now() - until).toBeGreaterThanOrEqual(15 * 60_000);
	});

	it('reads the whole archive only where the recent part is thin', async () => {
		read.mockResolvedValueOnce({ rows: [north()] } as never);
		read.mockResolvedValueOnce({ rows: [north(), north()] } as never);
		expect((await (await GET(event())).json()).passes).toBe(2);
		const from = read.mock.calls.map((c) => Date.parse(c[1]![4] as string));
		expect(from[0]).toBeGreaterThan(Date.now() - 500 * 86_400_000);
		expect(from[1]).toBe(0);

		read.mockClear();
		read.mockResolvedValue({ rows: Array.from({ length: 10 }, north) } as never);
		await GET(event());
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('takes the direction from the trail before the course', async () => {
		read.mockResolvedValue({ rows: [] } as never);
		await GET(event(`${Q}&trail=8.5,47.3;8.4996,47.3`));
		expect(read.mock.calls[0][1]![7]).toBeCloseTo(90, 0);
	});

	it.each([
		['no earlier drive', () => read.mockResolvedValue({ rows: [] } as never)],
		['a failing read', () => read.mockRejectedValue(new Error('down'))]
	])('asks the statistics after %s', async (_n, given) => {
		given();
		const body = await (await GET(event())).json();
		expect(body.source).toBe('statistics');
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it('gives up on a slow read and asks the statistics', async () => {
		vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
		read.mockImplementation(async (_sql, _p, opts) => {
			expect(opts!.signal!.aborted).toBe(true);
			throw new DOMException('Aborted', 'AbortError');
		});
		expect((await (await GET(event())).json()).source).toBe('statistics');
	});

	it('stops the read when the client goes away, and asks nobody else', async () => {
		const socket = new EventEmitter();
		read.mockImplementation(async (_sql, _p, opts) => {
			socket.emit('close');
			expect(opts!.signal!.aborted).toBe(true);
			throw new DOMException('Aborted', 'AbortError');
		});
		expect((await GET(event(Q, socket))).status).toBe(499);
		expect(upstream).not.toHaveBeenCalled();
		expect(socket.listenerCount('close')).toBe(0);
	});

	it.each(['lat=x&lon=8', 'lat=47&lon=8&course=0&trail=8.5', 'lat=47&lon=8&horizon=x'])(
		'refuses %s',
		async (q) => {
			await expect(GET(event(`/api/predict-path?${q}`))).rejects.toMatchObject({ status: 400 });
		}
	);
});
