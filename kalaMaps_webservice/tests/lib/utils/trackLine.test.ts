import { describe, it, expect } from 'vitest';
import { drivenHead, withHead, drivenLineLayers, drivenSegments, predictionLayers, CASING_COLOR_DARK_MAP, onDarkMap, trackLineLayers, EDGE_COLOR_DARK_MAP } from '$lib/utils/trackLine';
import { COORD_STEP_M, haversineM } from '$lib/utils/flybyCorridor';
import { speedColorKmh } from '$lib/utils/colormap';
import { TRIP_GAP_S } from '$lib/shared/trips';

// /map's prediction and live delta's stretch ahead are both drawn through here.
describe('predictionLayers', () => {
	const segments = [
		{ idx: 0, path: [[7.4, 47.19], [7.401, 47.19]], speed: 30 },
		{ idx: 1, path: [[7.401, 47.19], [7.402, 47.19]], speed: 120 }
	];

	it('draws the trip line in speed colours, translucent, cased along the whole path', () => {
		const [casing, core] = predictionLayers('p', segments);
		const whole = [
			[7.4, 47.19],
			[7.401, 47.19],
			[7.402, 47.19]
		];
		for (const layer of [casing, core]) {
			expect(layer.getPath(layer.data[0])).toEqual(whole);
			expect(layer.opacity).toBe(0.6);
			expect(layer.extensions).toBeUndefined();
		}
		expect([casing.id, core.id]).toEqual(['p-casing', 'p-core']);
		// A vertex has the colour of the hop that begins there.
		const colours = core.getColor(core.data[0]);
		expect(colours.map((c: number[]) => c.slice(0, 3))).toEqual(
			[30, 120, 120].map((v) => speedColorKmh(v).slice(0, 3))
		);
	});

	it('is fainter where fewer of the earlier drives went, casing and core alike', () => {
		const shared = [
			{ ...segments[0], share: 1 },
			{ ...segments[1], share: 0.2 }
		];
		for (const layer of predictionLayers('p', shared)) {
			const [near, far] = layer.getColor(layer.data[0]).map((c: number[]) => c[3]);
			expect(far).toBeLessThan(near / 2);
			expect(far).toBeGreaterThan(0);
		}
	});

	it('dashes a guess, and other ways thin and dashed under the main one', () => {
		const guess = predictionLayers('p', segments, { guess: true });
		expect(guess.every((l) => l.extensions.length === 1)).toBe(true);
		// Dashes are added when a layer is made: a guess is another layer than a driven way.
		expect(guess.map((l) => l.id)).not.toContain('p-core');

		const layers = predictionLayers('p', segments, { branches: [segments] });
		expect(layers.map((l) => l.id)).toEqual([
			'p-branch-0-casing',
			'p-branch-0-core',
			'p-casing',
			'p-core'
		]);
		expect(layers[1].extensions).toHaveLength(1);
		expect(layers[1].getWidth).toBeLessThan(layers[3].getWidth);
	});

	it('draws nothing without segments', () => {
		expect(predictionLayers('p', [])).toEqual([]);
	});
});

/** A fix `m` metres due east of 7.4, 47.19. */
const fix = (m: number, kmh = 36) => ({
	lon: 7.4 + m / (111_195 * Math.cos((47.19 * Math.PI) / 180)),
	lat: 47.19,
	kmh
});
const lengthM = (s: { path: number[][] }) =>
	haversineM(s.path[0][0], s.path[0][1], s.path[1][0], s.path[1][1]);

describe('withHead', () => {
	it("puts the head's casing under the line and its core over it", () => {
		const head = drivenHead('h', { ...fix(0), kmh: 30 }, { lng: 8.001, lat: 47 });
		const line = drivenLineLayers('l', drivenSegments([fix(0), fix(20)]));
		expect(withHead(line, head).map((l) => l.id)).toEqual([
			'h-casing',
			'l-casing',
			'l-core',
			'h-core'
		]);
		expect(withHead(line, [])).toBe(line);
	});
});

describe('drivenSegments', () => {
	it('joins no two fixes a trip gap apart, and the chevrons break there', () => {
		const at = (m: number, s: number) => ({ ...fix(m), t: s * 1000 });
		const gap = TRIP_GAP_S + 1;
		const segs = drivenSegments([at(0, 0), at(20, 1), at(500, 1 + gap), at(520, 2 + gap)]);
		expect(segs.map((s) => s.path[0])).toEqual([
			[fix(0).lon, fix(0).lat],
			[fix(500).lon, fix(500).lat]
		]);
		expect(segs[1].idx).toBeGreaterThan(segs[0].idx + 1);
		// A silence of exactly the gap is the same trip.
		expect(drivenSegments([at(0, 0), at(20, TRIP_GAP_S)])).toHaveLength(1);
	});

	it('ends at the newest fix and uses only fix positions', () => {
		const fixes = [0, 20, 40, 45].map((m) => fix(m));
		const segs = drivenSegments(fixes);
		const positions = fixes.map((f) => [f.lon, f.lat]);
		for (const s of segs) for (const v of s.path) expect(positions).toContainEqual(v);
		expect(segs[0].path[0]).toEqual(positions[0]);
		expect(segs[segs.length - 1].path[1]).toEqual(positions[3]);
		expect(segs.map((s) => s.idx)).toEqual([0, 1, 2]);
	});

	it('gives a parked car no zero-length segment, at the end or in the middle', () => {
		const parked = (m: number) => Array.from({ length: 30 }, () => fix(m, 0));
		const segs = drivenSegments([fix(0), ...parked(20), fix(40), ...parked(60)]);
		expect(segs).toHaveLength(3);
		for (const s of segs) expect(lengthM(s)).toBeGreaterThan(0);
		expect(segs[2].path[1]).toEqual([fix(60).lon, fix(60).lat]);
		// Parked within a step of the last kept fix: the line still reaches it.
		const near = drivenSegments([fix(0), fix(20), ...parked(25)]);
		expect(near).toHaveLength(2);
		for (const s of near) expect(lengthM(s)).toBeGreaterThan(0);
		expect(near[1].path[1]).toEqual([fix(25).lon, fix(25).lat]);
	});

	it('thins to COORD_STEP_M, apart from the last segment', () => {
		const segs = drivenSegments(Array.from({ length: 101 }, (_, i) => fix(i * 4)));
		expect(segs.length).toBeGreaterThan(1);
		for (const s of segs.slice(0, -1)) {
			expect(lengthM(s)).toBeGreaterThanOrEqual(COORD_STEP_M);
			expect(lengthM(s)).toBeLessThan(COORD_STEP_M + 4);
		}
		expect(segs[segs.length - 1].path[1]).toEqual([fix(400).lon, fix(400).lat]);
	});

	it('gives each segment the speed of the fix it ends at', () => {
		const segs = drivenSegments([fix(0, 10), fix(20, 20), fix(25, 25), fix(40, 30)]);
		expect(segs.map((s) => s.speed)).toEqual([20, 30]);
	});

	it('gives nothing for fewer than two distinct points', () => {
		for (const fixes of [[], [fix(0)], [fix(0), fix(0)], [fix(0), fix(0), fix(0)]]) {
			expect(drivenSegments(fixes)).toEqual([]);
			expect(drivenLineLayers('p', drivenSegments(fixes))).toEqual([]);
		}
	});
});

describe('drivenLineLayers', () => {
	it('cases each segment on its own', () => {
		const segs = drivenSegments([fix(0), fix(20), fix(40)]);
		const [casing, core] = drivenLineLayers('p', segs);
		expect(casing.id).toBe('p-casing');
		expect(casing.data.map(casing.getPath)).toEqual(segs.map((s) => s.path));
		expect(core.id).toBe('p-core');
		expect(core.data).toBe(segs);
	});
});

describe('casing on the dark map', () => {
	it('is light, and only the casing changes', () => {
		const [casing, core] = trackLineLayers({
			idPrefix: 't',
			casingPath: [
				[1, 2],
				[3, 4]
			],
			segments: []
		});
		expect(onDarkMap(casing)[0].getColor).toEqual(CASING_COLOR_DARK_MAP);
		expect(onDarkMap(core)[0]).toBe(core);
		expect(casing.getColor).not.toEqual(CASING_COLOR_DARK_MAP);
	});
});

describe('onDarkMap', () => {
	it("greys a forecast's casing and keeps each vertex's strength", () => {
		const hops = [
			{ idx: 0, path: [[7.4, 47.19], [7.401, 47.19]], speed: 0, share: 1 },
			{ idx: 1, path: [[7.401, 47.19], [7.402, 47.19]], speed: 200, share: 0.2 }
		];
		const [casing, core] = predictionLayers('p', hops);
		const [dark] = onDarkMap(casing);
		const bright = casing.getColor(casing.data[0]);
		expect(dark.getColor(dark.data[0])).toEqual(
			bright.map((c: number[]) => [...EDGE_COLOR_DARK_MAP, c[3]])
		);
		expect(onDarkMap(core)).toEqual([core]);
	});

	const driven = { idx: 0, speed: 0 };
	const ahead = { idx: 1, speed: 0 };
	const line = (darkEdge: unknown) => ({
		id: 'route',
		type: 'PathLayer',
		darkEdge,
		props: {
			getColor: (d: { idx: number }) => [48, 18, 59, d.idx ? 50 : 180],
			getWidth: 3,
			widthMinPixels: 2,
			widthMaxPixels: 24
		},
		updateTriggers: { getColor: [7, 200] }
	});

	it('lays an edge under a bare line, what is ahead fainter in both', () => {
		const [edge, core] = onDarkMap(line((d: { idx: number }) => d.idx >= 1));
		expect([edge.id, core.id, edge.pickable]).toEqual(['route-edge', 'route', false]);
		expect(edge.props.widthMinPixels).toBeGreaterThan(core.props.widthMinPixels);
		expect(edge.props.getWidth).toBeGreaterThan(core.props.getWidth);
		// The hue stays the speed's.
		expect(core.props.getColor(driven)).toEqual([48, 18, 59, 255]);
		expect(core.props.getColor(ahead).slice(0, 3)).toEqual([48, 18, 59]);
		expect(core.props.getColor(ahead)[3]).toBeLessThan(200);
		expect(edge.props.getColor(driven)).toEqual(EDGE_COLOR_DARK_MAP);
		expect(edge.props.getColor(ahead)[0]).toBeLessThan(EDGE_COLOR_DARK_MAP[0]);
		// Flat: deck compares a trigger's entries one by one.
		expect(core.updateTriggers.getColor).toEqual([7, 200, 'dark-map']);
		expect(edge.updateTriggers.getColor).toEqual([7, 200, 'dark-map']);
	});

	it('takes a line with no part ahead as driven', () => {
		const [edge, core] = onDarkMap(line(true));
		expect(edge.props.getColor(ahead)).toEqual(EDGE_COLOR_DARK_MAP);
		expect(core.props.getColor(ahead)[3]).toBe(255);
	});

	it('ends the edge square where a line carries on from another, the core round', () => {
		const config = line(true);
		const props = { ...config.props, capRounded: true };
		const [edge, core] = onDarkMap({ ...config, props, edgeButt: true });
		expect([edge.props.capRounded, core.props.capRounded]).toEqual([false, true]);
		expect(onDarkMap({ ...config, props })[0].props.capRounded).toBe(true);
	});
});
