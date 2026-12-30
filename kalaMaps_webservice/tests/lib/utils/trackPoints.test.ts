import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildTrackPointsConfig, getColorForSpeed, type MvtFeature } from '$lib/utils/trackPoints';
import { deviceRgb } from '$lib/utils/deviceColor';

const pt = (server_id: string, deviceid: number, speed = 20): MvtFeature => ({
	properties: { server_id, deviceid, speed }
});

function accessors(color?: 'speed' | 'device') {
	const { props } = buildTrackPointsConfig({
		url: '/api/v1/mvt/{z}/{x}/{y}.mvt',
		keys: new Set(['s1:7']),
		visible: true,
		color
	});
	return props;
}

describe('buildTrackPointsConfig', () => {
	it('colours and keeps selected devices, hides and filters out the rest', () => {
		const p = accessors();
		expect(p.getFillColor(pt('s1', 7))).toEqual(getColorForSpeed(20));
		expect(p.getLineColor(pt('s1', 7, 40))).toEqual(getColorForSpeed(40));
		expect(p.getFilterValue(pt('s1', 7))).toBe(1);
		for (const f of [pt('s1', 8), pt('s2', 7), { properties: {} }, {}]) {
			expect(p.getFillColor(f)).toEqual([0, 0, 0, 0]);
			expect(p.getFilterValue(f)).toBe(0);
		}
		expect(p.getLineWidth).toBe(3);
	});

	it('gives each device its own colour in device mode, computed once per device', () => {
		const p = accessors('device');
		const a = p.getFillColor(pt('s1', 7, 10));
		expect(a).toEqual([...deviceRgb({ serverId: 's1', deviceId: 7 }), 204]);
		expect(p.getFillColor(pt('s1', 7, 90))).toBe(a);
		expect(p.getFillColor(pt('s1', 8))).toEqual([0, 0, 0, 0]);
	});

	it('marks its points as stacked, for the steeper fade', () => {
		const config = buildTrackPointsConfig({ url: 'u', keys: new Set(), visible: true });
		expect(config.stacked).toBe(true);
	});

	it('keeps one order across tiles by depth, except under extruded layers', () => {
		const opts = { url: 'u', keys: new Set<string>(), visible: true };
		const flat = buildTrackPointsConfig(opts);
		const under = buildTrackPointsConfig({ ...opts, under3d: true });
		expect([flat.depthTest, flat.extensions.length]).toEqual([true, 3]);
		expect([under.depthTest, under.extensions.length]).toEqual([false, 2]);
	});
});

describe('the points fetch', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('takes the bytes from the store and parses them with the layer loaders', async () => {
		const server = vi.fn(async () => ({
			ok: true,
			arrayBuffer: async () => new TextEncoder().encode('tile').buffer
		}));
		vi.stubGlobal('fetch', server);
		const loader = {
			name: 'text',
			id: 'text',
			module: 'test',
			version: '0',
			extensions: ['mvt'],
			mimeTypes: ['application/x-protobuf'],
			options: {},
			parse: async (bytes: ArrayBuffer) => new TextDecoder().decode(bytes)
		};
		const { props } = buildTrackPointsConfig({ url: 'u', keys: new Set(), visible: true });
		const loadOptions = { core: { mimeType: 'application/x-protobuf' } };
		const o = { layer: { props: { loaders: [loader] } }, loadOptions };
		expect(await props.fetch('http://p/0/0/0.mvt', o)).toBe('tile');
		expect(await props.fetch('http://p/0/0/0.mvt', o)).toBe('tile');
		expect(server).toHaveBeenCalledTimes(1);
	});
});
