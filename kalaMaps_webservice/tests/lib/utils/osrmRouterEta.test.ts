import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from 'svelte/store';

// The route panel treats eta_s === null as 'ETA in flight' and undefined as 'unavail.'.
const access = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('$lib/stores/statsAccess', async () => {
	const { writable } = await import('svelte/store');
	access.value = writable(false);
	return { statsAccess: access.value };
});

import { queryOSRMAndDisplayRoute } from '../../../src/lib/utils/osrm_router';
import { routeInfo } from '../../../src/lib/stores/shared';

const osrm = {
	routes: [{ duration: 60, distance: 1000, geometry: { coordinates: [[7, 46], [7.1, 46.1]] }, legs: [] }]
};

beforeEach(() => {
	process.env.PUBLIC_OSRM_BASE_URL = 'http://osrm';
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) =>
			String(url).includes('/api/route-eta')
				? { ok: false, status: 403, json: async () => ({}) }
				: { ok: true, json: async () => osrm }
		)
	);
});
afterEach(() => vi.unstubAllGlobals());

describe('route ETA without a device grant', () => {
	it('settles on unavailable instead of leaving the in-flight seed, and asks no server', async () => {
		(access.value as ReturnType<typeof writable<boolean>>).set(false);
		await queryOSRMAndDisplayRoute([7, 46], [7.1, 46.1]);
		await Promise.resolve();
		const info = get(routeInfo);
		expect(info).toHaveLength(1);
		expect(info[0].eta_s).toBeUndefined();
		const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
		expect(urls.some((u) => u.includes('/api/route-eta'))).toBe(false);
	});

	it('with a grant the request is made, and a refusal settles the same way', async () => {
		(access.value as ReturnType<typeof writable<boolean>>).set(true);
		await queryOSRMAndDisplayRoute([7, 46], [7.1, 46.1]);
		await new Promise((r) => setTimeout(r, 0));
		expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes('/api/route-eta'))).toBe(true);
		expect(get(routeInfo)[0].eta_s).toBeUndefined();
	});
});
