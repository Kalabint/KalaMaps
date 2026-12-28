import { describe, it, expect, vi, beforeEach } from 'vitest';

// Statistics across all devices need a device grant. Mock the DB edge (grant lookup and the
// aggregate queries) and fetch (the fuposta upstream), run the real handlers and the
// real requireStatsAccess, and assert that a grant-less user reaches neither.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn()
}));

import { kmQuery, kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { GET as h3Cells } from '../../../src/routes/(protected)/api/h3-cells/[z]/[x]/[y]/+server';
import { GET as h3Flow } from '../../../src/routes/(protected)/api/h3-flow/[z]/[x]/[y]/+server';
import { GET as h3CellDir } from '../../../src/routes/(protected)/api/h3-cell-dir/+server';
import { GET as fuposta } from '../../../src/routes/(protected)/api/fuposta/+server';
import { GET as predictPath } from '../../../src/routes/(protected)/api/predict-path/+server';
import { GET as reachability } from '../../../src/routes/(protected)/api/reachability/+server';
import { POST as cellStats } from '../../../src/routes/(protected)/api/cell-stats/+server';
import { POST as routeCells } from '../../../src/routes/(protected)/api/route-cells/+server';
import { POST as routeEta } from '../../../src/routes/(protected)/api/route-eta/+server';
import { POST as routeStats } from '../../../src/routes/(protected)/api/route-stats/+server';

const kmQueryMock = vi.mocked(kmQuery);
const kmQueryLongMock = vi.mocked(kmQueryLong);
const fetchMock = vi.fn();

const coords = [
	[8.5, 47.3],
	[8.6, 47.4]
];

/* eslint-disable @typescript-eslint/no-explicit-any */
function event(path: string, user: { id: number; isAdmin: boolean }, body?: unknown): any {
	const url = new URL(`http://localhost${path}`);
	return {
		locals: { user },
		url,
		params: { z: '14', x: '8580', y: '5738' },
		request: {
			json: async () => body,
			signal: new AbortController().signal
		}
	};
}

const handlers: [string, (e: any) => Promise<Response> | Response, string, unknown?][] = [
	['h3-cells', h3Cells, '/api/h3-cells/14/8580/5738?collapse=all'],
	['h3-flow', h3Flow, '/api/h3-flow/14/8580/5738?hour=8'],
	['h3-cell-dir', h3CellDir, '/api/h3-cell-dir?h3=8a1fb46622dffff&resolution=10'],
	['fuposta', fuposta, '/api/fuposta?lat=47.3&lon=8.5'],
	['predict-path', predictPath, '/api/predict-path?lat=47.3&lon=8.5'],
	['reachability', reachability, '/api/reachability?lat=47.3&lon=8.5'],
	['cell-stats', cellStats, '/api/cell-stats', { keys: ['a:1:2'] }],
	['route-cells', routeCells, '/api/route-cells', { coords }],
	['route-eta', routeEta, '/api/route-eta', { coords }],
	['route-stats', routeStats, '/api/route-stats', { coords, mode: 'speed' }]
];

beforeEach(() => {
	vi.clearAllMocks();
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});

describe('fleet-wide statistics need a device grant', () => {
	it.each(handlers)('%s: 403 without a grant, nothing queried upstream', async (_n, h, path, body) => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never); // empty grant set
		await expect(h(event(path, { id: 7, isAdmin: false }, body))).rejects.toMatchObject({
			status: 403
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(kmQueryLongMock).not.toHaveBeenCalled();
		expect(kmQueryMock).toHaveBeenCalledTimes(1); // only the grant lookup
	});

	it.each(handlers.filter(([n]) => !n.startsWith('h3-')))(
		'%s: a granted user reaches the upstream',
		async (_n, h, path, body) => {
			kmQueryMock.mockResolvedValueOnce({
				rowCount: 1,
				rows: [{ server_id: 'traccar', device_id: '10' }]
			} as never);
			fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
			const res = await h(event(path, { id: 7, isAdmin: false }, body));
			expect(res.status).toBe(200);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		}
	);

	it('an admin reaches the upstream without a grant lookup', async () => {
		fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
		const res = await fuposta(event('/api/fuposta?lat=47.3&lon=8.5', { id: 1, isAdmin: true }));
		expect(res.status).toBe(200);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('h3-cell-dir answers a granted user with a private Cache-Control', async () => {
		kmQueryMock
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ server_id: 's', device_id: '1' }] } as never)
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		const res = await h3CellDir(
			event('/api/h3-cell-dir?h3=8a1fb46622dffff&resolution=10', { id: 7, isAdmin: false })
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('Cache-Control')).toMatch(/^private/);
	});
});
