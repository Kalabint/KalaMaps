import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildTrackPointsConfig, getColorForSpeed, type MvtFeature } from '$lib/utils/trackPoints';
import { deviceRgb } from '$lib/utils/deviceColor';
import { DataFilterExtension } from '@deck.gl/extensions';
import { PointOrderExtension } from '$lib/utils/pointOrder';
import { TileFadeExtension } from '$lib/utils/tileFade';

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
		// The order before the fade: the depth goes by the disc's own alpha, not the faded one.
		expect(flat.extensions.map((e: object) => e.constructor)).toEqual([
			DataFilterExtension,
			PointOrderExtension,
			TileFadeExtension
		]);
	});
});

describe('a tile\'s ready arrays', () => {
	// Two devices on s1, one on s2; speeds in knots. A column the features do not all
	// carry holds 0 for those without, as the loader leaves it.
	const rows = [
		['s1', 7, 20],
		['s1', 8, 90],
		['s2', 7, 0],
		['s1', 7, 400],
		['s1', 9, 33]
	] as const;
	const content = (speed: boolean) => ({
		byteLength: 100,
		points: {
			positions: { value: new Float32Array(2 * rows.length), size: 2 },
			featureIds: { value: Uint16Array.from(rows, (_, i) => i), size: 1 },
			properties: rows.map(([server_id]) => ({ server_id })),
			numericProps: {
				deviceid: { value: Float32Array.from(rows, (r) => r[1]), size: 1 },
				...(speed ? { speed: { value: Float32Array.from(rows, (r) => r[2]), size: 1 } } : {})
			}
		}
	});
	const config = (keys: string[], color?: 'speed' | 'device') =>
		buildTrackPointsConfig({ url: 'u', keys: new Set(keys), visible: true, color }).props;

	it.each([
		['speed', true],
		['speed', false],
		['device', true]
	] as const)('match the accessors, coloured by %s, speed column %s', (color, speed) => {
		const props = config(['s1:7', 's1:8'], color);
		const { attributes } = props.styleTile(content(speed)).points;
		expect(attributes.getLineColor).toBe(attributes.getFillColor);
		expect(attributes.getFillColor.value).toBeInstanceOf(Uint8ClampedArray);
		rows.forEach(([server_id, deviceid, knots], i) => {
			const f = { properties: { server_id, deviceid, ...(speed ? { speed: knots } : {}) } };
			expect([...attributes.getFillColor.value.slice(4 * i, 4 * i + 4)]).toEqual(
				props.getFillColor(f)
			);
			expect(attributes.getFilterValue.value[i]).toBe(props.getFilterValue(f));
		});
		expect([...attributes.getFilterValue.value]).toEqual([1, 1, 0, 1, 0]);
	});

	it('are filled anew for another selection or colour, and kept for the same', () => {
		const tile = content(true);
		const first = config(['s1:7']).styleTile(tile);
		expect(config(['s1:7']).styleTile(tile)).toBe(first);
		const other = config(['s2:7']).styleTile(tile);
		expect([...other.points.attributes.getFilterValue.value]).toEqual([0, 0, 1, 0, 0]);
		const byDevice = config(['s2:7'], 'device').styleTile(tile);
		expect(byDevice).not.toBe(other);
		expect(byDevice.byteLength).toBe(100);
		expect(byDevice.points.positions).toBe(tile.points.positions);
		expect(tile.points).not.toHaveProperty('attributes');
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
