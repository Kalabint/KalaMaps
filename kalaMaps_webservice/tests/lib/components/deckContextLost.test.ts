// A lost WebGL context: no developer box over the page, no layer built while it is
// away, and one deck.gl overlay with the present layers once it is back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';

type Props = { layers: { id: string }[]; deviceProps: { debugShaders: string } };
const made = vi.hoisted(() => ({
	overlays: [] as { props: Props; sets: number; finalized: boolean }[],
	maps: [] as { emit: (type: string) => void; listeners: (type: string) => number }[]
}));
vi.mock('@deck.gl/maplibre', () => ({
	MapLibreOverlay: class {
		sets = 0;
		finalized = false;
		constructor(public props: Props) {
			made.overlays.push(this);
		}
		setProps(props: Partial<Props>) {
			Object.assign(this.props, props);
			this.sets++;
		}
		finalize() {
			this.finalized = true;
		}
	}
}));
vi.mock('$app/navigation', () => ({ beforeNavigate() {} }));
vi.mock('$lib/utils/mapInit', () => ({
	createKalaMap: () => {
		const on: Record<string, Set<() => void>> = {};
		// Not a plain object: $state would proxy it, and the shell compares maps.
		const map = Object.assign(Object.create({}), {
			on: (type: string, f: () => void) => (on[type] ??= new Set()).add(f),
			off: (type: string, f: () => void) => on[type]?.delete(f),
			once() {},
			emit: (type: string) => [...(on[type] ?? [])].forEach((f) => f()),
			listeners: (type: string) => on[type]?.size ?? 0,
			addControl() {},
			removeControl() {},
			remove() {},
			resize() {},
			getCenter: () => ({ lng: 8, lat: 47 }),
			getZoom: () => 10,
			getPitch: () => 0,
			getBearing: () => 0,
			getLayer: () => undefined
		});
		made.maps.push(map);
		return map;
	}
}));

import Harness from './MapShellOverlayHarness.svelte';

const layer = (id: string) => ({
	id,
	type: 'ScatterplotLayer',
	props: { data: [{ position: [8, 47] }] }
});

beforeEach(() => {
	made.overlays.length = 0;
	made.maps.length = 0;
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('a lost WebGL context', () => {
	it.each([
		[false, 'never'],
		[true, 'errors']
	])('under vite dev = %s, luma shows its shader box: %s', (dev, trigger) => {
		vi.stubEnv('DEV', dev);
		render(Harness, { layerConfigs: [] });
		expect(made.overlays[0].props.deviceProps.debugShaders).toBe(trigger);
	});

	it('builds no layer while away, then has one overlay with the present layers', async () => {
		const { rerender } = render(Harness, { layerConfigs: [layer('a')] });
		const [old] = made.overlays;
		made.maps[0].emit('webglcontextlost');
		const sets = old.sets;
		await rerender({ layerConfigs: [layer('a'), layer('b')] });
		expect(old.sets).toBe(sets);

		made.maps[0].emit('webglcontextrestored');
		await vi.waitFor(() => expect(made.overlays).toHaveLength(2));
		const [, next] = made.overlays;
		expect(old.finalized).toBe(true);
		expect(next.finalized).toBe(false);
		expect(next.props.layers.map((l) => l.id)).toEqual(['a', 'b']);
		expect(made.maps[0].listeners('webglcontextlost')).toBe(0);
		expect(made.maps[1].listeners('webglcontextlost')).toBe(1);
	});
});

describe('the installed luma.gl', () => {
	it("writes no box for a failed shader with debugShaders 'never'", async () => {
		const { Shader } = await vi.importActual<typeof import('@luma.gl/core')>('@luma.gl/core');
		const show = vi.fn();
		const shader = (debugShaders: string) => ({
			props: { debugShaders },
			compilationStatus: 'error',
			getCompilationInfo: async () => [],
			_displayShaderLog: show
		});
		await Shader.prototype.debugShader.call(shader('never') as never);
		expect(show).not.toHaveBeenCalled();
		await Shader.prototype.debugShader.call(shader('errors') as never);
		expect(show).toHaveBeenCalledOnce();
	});
});
