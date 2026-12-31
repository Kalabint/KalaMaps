import { describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../src/routes/(protected)/api/mcp/+server';
import { TOOLS, isoIn, percentile } from '$lib/server/api/mcpTools';
import { keyMayCall, ENDPOINTS } from '$lib/server/api/catalog';
import { urlPath } from '$lib/server/api/openapi';
import { OBSERVATIONS_PER_MIN } from '$lib/server/security/apiKeyAuth';
import { _resetForTests } from '$lib/server/security/rateLimiter';

const KEY = 'Bearer kmk_' + 'k'.repeat(43);
const DEVICES = [
	{ serverId: 'a', id: 1, name: 'One', disabled: false, lastFixtime: '2026-03-01T10:00:00.000Z' }
];
const T0 = Date.parse('2026-03-01T08:00:00Z');

/** The endpoints, answering with invented data. */
const ANSWERS: Record<string, unknown> = {
	'/api/devices': DEVICES,
	'/api/places': {
		places: [{ id: 1, name: 'Depot', icon: 'work', lat: 10.1235, lon: 20, radiusM: 100 }]
	},
	'/api/devices/1/last': {
		fix: {
			ts: T0,
			ageS: 60,
			lat: 10.123456789,
			lon: 20,
			speedKmh: null,
			courseDeg: 90.4,
			altitudeM: null,
			accuracyM: 3
		}
	},
	'/api/pulse': {
		days: ['2026-02-28', '2026-03-01'],
		devices: [{ byDay: [{ day: '2026-03-01', distanceM: 12345, movingS: 600, trips: 2 }] }]
	},
	'/api/review': {
		period: '2026-03-01/2026-03-31',
		running: false,
		from: '2026-03-01',
		to: '2026-03-31',
		since: '2026-01-01',
		stays: [
			{
				at: [20, 10],
				arrived: T0,
				left: T0 + 3_600_000,
				drive: T0 - 600_000,
				lengthS: 3600,
				insideS: 3600
			}
		],
		figures: {
			distanceM: 12345,
			drives: 2,
			drivingS: 600,
			daysDriven: 1,
			longest: null,
			farthestM: null,
			newCells: null,
			busiest: null
		},
		before: null
	},
	'/api/drives': {
		drives: [
			{
				startedAt: T0,
				endedAt: T0 + 600_000,
				durationS: 600,
				distanceM: 5000,
				maxKmh: 62,
				startLat: 10.1235,
				startLon: 20,
				endLat: 11,
				endLon: 20
			}
		]
	},
	'/api/passes': {
		total: 1,
		passes: [
			{
				serverId: 'a',
				deviceId: 1,
				first: '2026-03-01T08:00:00.000Z',
				kmh: 41.6,
				drive: { startedAt: T0, endedAt: T0 + 600_000, distanceM: 5000 }
			}
		]
	},
	'/api/route-stats': {
		edges: [0, 10, 20, 30],
		positions: [{ cum_km: 0.008, n: 25, cdf: [0, 0.2, 0.8, 1], hour: true }]
	},
	'/api/reachability': {
		cells: [
			{ h3_index: '8a0000000007fff', minutes: 0 },
			{ h3_index: '8a0000000027fff', minutes: 4 }
		]
	}
};

/** NDJSON as the endpoint writes it, with an integer no JavaScript number holds. */
const LINES =
	'{"record":"position","id":"1","attributes":{"big":12345678901234567890}}\n{"record":"end","more":false}\n';
const ndjson = () => new Response(LINES, { headers: { 'content-type': 'application/x-ndjson' } });
const answered = (path: string) =>
	path.startsWith('/api/observations?') ? ndjson() : Response.json(ANSWERS[path.split('?')[0]]);

interface Sent {
	path: string;
	method: string;
	headers: Record<string, string>;
	body?: string;
}

async function post(
	message: unknown,
	headers: Record<string, string> = {},
	answer: (path: string) => Response = answered,
	locals: object = {}
) {
	const sent: Sent[] = [];
	const url = 'http://192.0.2.10:27155/api/mcp';
	const event = {
		request: new Request(url, {
			method: 'POST',
			headers: { authorization: KEY, host: '192.0.2.10:27155', ...headers },
			body: typeof message === 'string' ? message : JSON.stringify(message)
		}),
		getClientAddress: () => '192.0.2.50',
		locals,
		fetch: vi.fn(async (path: string, init: Omit<Sent, 'path'>) => {
			sent.push({ path, ...init });
			return answer(path);
		})
	};
	const res = await POST(event as never);
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null, sent };
}

const rpc = (method: string, params?: unknown, id: unknown = 1) => ({
	jsonrpc: '2.0',
	id,
	method,
	...(params !== undefined && { params })
});

const call = async (name: string, args: unknown, answer?: (path: string) => Response) => {
	const r = await post(rpc('tools/call', { name, arguments: args }), {}, answer);
	expect(r.status).toBe(200);
	return { ...r, result: r.body.result, data: r.body.result?.structuredContent };
};

const META = {
	'io.modelcontextprotocol/protocolVersion': '2026-07-28',
	'io.modelcontextprotocol/clientCapabilities': {}
};
const modern = (method: string, params: object = {}, headers: Record<string, string> = {}) =>
	post(rpc(method, { ...params, _meta: META }), {
		'mcp-protocol-version': '2026-07-28',
		'mcp-method': method,
		...headers
	});

describe('handshake (up to 2025-11-25)', () => {
	it('agrees on a known version and offers its own for another', async () => {
		for (const [asked, got] of [
			['2025-11-25', '2025-11-25'],
			['2025-06-18', '2025-06-18'],
			['2025-03-26', '2025-11-25'],
			['1999-01-01', '2025-11-25']
		]) {
			const r = await post(rpc('initialize', { protocolVersion: asked, capabilities: {} }));
			expect(r.body.result.protocolVersion).toBe(got);
			expect(r.body.result.capabilities).toEqual({ tools: {} });
			expect(r.body.result.serverInfo.name).toBe('kalamaps');
		}
	});

	it('answers a notification with 202 and no body', async () => {
		const r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
		expect(r.status).toBe(202);
		expect(r.body).toBeNull();
	});

	it('pings, and lists tools that only read', async () => {
		expect((await post(rpc('ping'))).body.result).toEqual({});
		const { tools } = (await post(rpc('tools/list'))).body.result;
		expect(tools.map((t: { name: string }) => t.name)).toEqual([
			'list_devices',
			'last_position',
			'activity',
			'drives',
			'review',
			'time_at_places',
			'positions',
			'drive_track',
			'passes',
			'usual_speed',
			'travel_time_area'
		]);
		for (const t of tools) {
			expect(t.annotations.readOnlyHint).toBe(true);
			expect(t.inputSchema.type).toBe('object');
		}
	});

	it('refuses an unknown method, an unknown version header, batches and junk', async () => {
		expect((await post(rpc('resources/list'))).body.error.code).toBe(-32601);
		const version = await post(rpc('tools/list'), { 'mcp-protocol-version': '1999-01-01' });
		expect(version.status).toBe(400);
		const batch = await post([rpc('ping')]);
		expect([batch.status, batch.body.error.code]).toEqual([400, -32600]);
		const junk = await post('{');
		expect([junk.status, junk.body.error.code]).toEqual([400, -32700]);
		expect((await post({ id: 1, method: 'ping' })).status).toBe(400);
		expect((await post(rpc('ping', undefined, null))).status).toBe(400);
	});

	it('refuses a foreign Origin with 403 and calls nothing', async () => {
		for (const origin of ['http://evil.example', 'null']) {
			const r = await post(rpc('tools/call', { name: 'list_devices' }), { origin });
			expect(r.status).toBe(403);
			expect(r.sent).toEqual([]);
		}
		const own = await post(rpc('ping'), { origin: 'http://192.0.2.10:27155' });
		expect(own.status).toBe(200);
	});
});

describe('2026-07-28, without a handshake', () => {
	it('discovers, lists and calls', async () => {
		const d = await modern('server/discover');
		expect(d.body.result).toMatchObject({
			resultType: 'complete',
			supportedVersions: ['2026-07-28'],
			cacheScope: 'private'
		});
		const l = await modern('tools/list');
		expect(l.body.result).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000 });
		expect(l.body.result.tools).toHaveLength(TOOLS.length);
		const c = await modern(
			'tools/call',
			{ name: 'list_devices', arguments: {} },
			{ 'mcp-name': 'list_devices' }
		);
		expect(c.body.result.resultType).toBe('complete');
		expect(c.body.result.structuredContent.devices).toHaveLength(1);
	});

	it('refuses headers that differ from the body', async () => {
		const name = { name: 'list_devices' };
		for (const r of [
			await modern('tools/list', {}, { 'mcp-method': 'tools/call' }),
			await modern('tools/list', {}, { 'mcp-protocol-version': '2025-11-25' }),
			await modern('tools/call', name, { 'mcp-name': 'drives' }),
			await modern('tools/call', name)
		]) {
			expect([r.status, r.body.error.code]).toEqual([400, -32020]);
			expect(r.sent).toEqual([]);
		}
		const encoded = `=?base64?${Buffer.from('list_devices').toString('base64')}?=`;
		expect((await modern('tools/call', name, { 'mcp-name': encoded })).status).toBe(200);
	});

	it('needs its _meta, refuses another version and unknown methods', async () => {
		const bare = await post(rpc('tools/list'), { 'mcp-protocol-version': '2026-07-28' });
		expect([bare.status, bare.body.error.code]).toEqual([400, -32602]);
		const other = await post(
			rpc('tools/list', {
				_meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' }
			}),
			{ 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' }
		);
		expect([other.status, other.body.error.code]).toEqual([400, -32022]);
		expect(other.body.error.data.requested).toBe('2099-01-01');
		const ping = await modern('ping');
		expect([ping.status, ping.body.error.code]).toEqual([404, -32601]);
	});
});

describe('tools', () => {
	const range = { from: '2026-03-01T00:00:00+01:00', to: '2026-03-02T00:00:00+01:00' };
	const ARGS: Record<string, object> = {
		list_devices: {},
		last_position: { device: 'a:1' },
		activity: { device: 'a:1', days: 2 },
		drives: { device: 'a:1', ...range },
		positions: { device: 'a:1' },
		drive_track: { device: 'a:1', ...range },
		review: { device: 'a:1', period: '2026-03-01/2026-03-31' },
		time_at_places: { device: 'a:1', period: '2026-03-01/2026-03-31' },
		passes: { lat: 10, lon: 20, ...range },
		usual_speed: { lat: 10, lon: 20, heading_deg: 90, hour_utc: 7 },
		travel_time_area: { lat: 10, lon: 20, minutes: 5 }
	};

	it.each(TOOLS.map((t) => t.name))(
		'%s calls only endpoints open to keys, as the caller',
		async (name) => {
			const { result, data, sent } = await call(name, ARGS[name]);
			expect(result.isError, result.content[0].text).toBeUndefined();
			// Records a line each are the text alone, so no number is read on the way.
			if (data) expect(JSON.parse(result.content[0].text)).toEqual(data);
			else expect(result.content[0].text).toBe(LINES);
			expect(sent.length).toBeGreaterThan(0);
			for (const s of sent) {
				expect(s.headers.authorization).toBe(KEY);
				const path = s.path.split('?')[0].replace(/\/1(\/|$)/, '/{id}$1');
				const listed = ENDPOINTS.find(
					(e) =>
						e.method === s.method &&
						urlPath(e.route).replace('{deviceId}', '{id}') === path
				);
				expect(listed, `${s.method} ${s.path}`).toBeDefined();
				expect(keyMayCall(s.method, listed!.route, {})).toBe(true);
			}
		}
	);

	it('answers with units, names and offsets', async () => {
		const last = await call('last_position', { device: 'a:1', time_zone: 'Europe/Zurich' });
		expect(last.data).toEqual({
			device: 'a:1',
			name: 'One',
			fix: {
				time: '2026-03-01T09:00:00+01:00',
				age_s: 60,
				lat: 10.123457,
				lon: 20,
				speed_kmh: null,
				course_deg: 90,
				altitude_m: null,
				accuracy_m: 3,
				place: 'Depot'
			}
		});
		const drives = await call('drives', {
			device: 'a:1',
			from: '2026-03-01T00:00:00Z',
			to: '2026-03-02T00:00:00Z'
		});
		expect(drives.data.drives[0]).toMatchObject({ from_place: 'Depot' });
		// An end in no named place is left out, not given as empty.
		expect(drives.data.drives[0]).not.toHaveProperty('to_place');
		const activity = await call('activity', { device: 'a:1', days: 2 });
		expect(activity.data.days).toEqual([
			{ day: '2026-03-01', distance_km: 12.35, moving_s: 600, drives: 2 }
		]);
		expect(activity.data.days_without_data).toEqual(['2026-02-28']);
		const speed = await call('usual_speed', ARGS.usual_speed);
		expect(speed.data).toMatchObject({
			speed_kmh: { p15: 7.5, p50: 15, p85: 22.5 },
			only_this_hour: true
		});
	});

	it('pages the stored observations with the times as given and the cursor', async () => {
		const after = '2026-03-01T08:00:00.000001Z~7~0';
		const from = '2026-03-01T08:00:00.000001+01:00';
		const r = await call('drive_track', { device: 'a:1', from, to: range.to, after, every: 3 });
		expect(r.result.content[0].text).toBe(LINES);
		const [path, q] = r.sent.at(-1)!.path.split('?');
		expect(path).toBe('/api/observations');
		expect(Object.fromEntries(new URLSearchParams(q))).toEqual({
			device: 'a:1',
			from,
			to: range.to,
			after,
			every: '3',
			limit: '500'
		});
		const all = await call('positions', { device: 'a:1', limit: 5000, table: 'raw' });
		expect(all.sent.at(-1)!.path).not.toContain('from=');
	});

	it('counts each read of observations once for its key, and no other tool', async () => {
		_resetForTests();
		const keyed = { apiKey: { id: 90 } };
		const run = (name: string) =>
			post(rpc('tools/call', { name, arguments: { device: 'a:1' } }), {}, answered, keyed);
		for (let i = 0; i < OBSERVATIONS_PER_MIN; i++) {
			expect((await run('positions')).body.result.isError).toBeUndefined();
		}
		const refused = await run('positions');
		expect(refused.body.result).toMatchObject({ isError: true });
		expect(refused.body.result.content[0].text).toContain('Try again in');
		expect(refused.sent.map((x) => x.path)).toEqual(['/api/devices']);
		expect((await run('last_position')).body.result.isError).toBeUndefined();
	});

	it('pages passes on to their total', async () => {
		const { data, sent } = await call('passes', { lat: 10, lon: 20, ...range, offset: 20 });
		expect(data).toMatchObject({ total: 1, offset: 20 });
		expect(sent.at(-1)!.path).toContain('offset=20');
	});

	it('gives bad input back as a usable tool error, calling nothing for it', async () => {
		for (const [name, args, part] of [
			['drives', { device: 'a:1', from: '2026-03-01T00:00:00', to: range.to }, 'offset'],
			['drives', { device: 'a:1', from: range.to, to: range.from }, 'before to'],
			['activity', { device: 'a:1', days: 0 }, 'days must be'],
			['positions', { device: 'a:1', limit: 5001 }, 'limit must be'],
			['drive_track', { device: 'a:1' }, 'from must be'],
			['last_position', { device: 'a:1', extra: 1 }, 'no argument'],
			['usual_speed', { lat: 10, lon: 20 }, 'heading_deg']
		] as const) {
			const { result, sent } = await call(name, args);
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain(part);
			// Which device it is may have been looked up; nothing of its data was read.
			expect(sent.map((x) => x.path).filter((x) => x !== '/api/devices')).toEqual([]);
		}
	});

	it("does not ask for a device outside the key's list", async () => {
		const { result, sent } = await call('drives', { device: 'a:2', ...range });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain('list_devices');
		expect(sent.map((s) => s.path)).toEqual(['/api/devices']);
	});

	it("passes an endpoint's refusal on in its words", async () => {
		const { result } = await call('travel_time_area', ARGS.travel_time_area, () =>
			Response.json({ message: 'No device access' }, { status: 403 })
		);
		expect(result).toMatchObject({ isError: true, content: [{ text: 'No device access' }] });
	});

	it('refuses an unknown tool and arguments that are no object', async () => {
		for (const params of [{ name: 'delete_device' }, { name: 'drives', arguments: [1] }]) {
			const r = await post(rpc('tools/call', params));
			expect(r.body.error.code).toBe(-32602);
			expect(r.sent).toEqual([]);
		}
	});

	it('helpers: offsets, percentiles', () => {
		expect(isoIn('Europe/Zurich', '2026-07-01T00:00:00Z')).toBe('2026-07-01T02:00:00+02:00');
		expect(isoIn('America/St_Johns', T0)).toBe('2026-03-01T04:30:00-03:30');
		expect(isoIn('UTC', T0 + 999)).toBe('2026-03-01T08:00:00+00:00');
		expect(percentile([0, 10], [0.9, 1], 0.5)).toBe(0);
		expect(percentile([0, 10], [0, 0.2], 0.5)).toBe(10);
	});
});
