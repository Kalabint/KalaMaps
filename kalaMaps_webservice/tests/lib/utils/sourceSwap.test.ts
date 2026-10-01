import { describe, it, expect } from 'vitest';
import { createSourceSwap, type SwapMap } from '$lib/utils/sourceSwap';

/** The parts of a MapLibre map the swap uses; load(id) marks a source loaded. */
function fakeMap() {
	const layers = new Map<string, Record<string, unknown>>();
	const sources = new Set<string>();
	const loaded = new Set<string>();
	const handlers: (() => void)[] = [];
	const map = {
		addSource: (id: string) => sources.add(id),
		removeSource: (id: string) => sources.delete(id),
		getSource: (id: string) => sources.has(id) || undefined,
		addLayer: (spec: { id: string; paint: Record<string, unknown> }) =>
			layers.set(spec.id, { ...spec.paint }),
		removeLayer: (id: string) => layers.delete(id),
		getLayer: (id: string) => layers.get(id),
		setPaintProperty: (id: string, k: string, v: unknown) => (layers.get(id)![k] = v),
		isSourceLoaded: (id: string) => loaded.has(id),
		on: (_: string, fn: () => void) => handlers.push(fn),
		off: (_: string, fn: () => void) => handlers.splice(handlers.indexOf(fn), 1)
	};
	return {
		map: map as unknown as SwapMap,
		layers,
		sources,
		handlers,
		load(id: string) {
			loaded.add(id);
			for (const fn of [...handlers]) fn();
		}
	};
}

const OPTS = {
	id: 'fog',
	layer: { type: 'heatmap' as const, 'source-layer': 'base_features' },
	paint: { 'heatmap-opacity': 1, 'heatmap-intensity': 1 },
	opacity: 'heatmap-opacity'
};

describe('createSourceSwap', () => {
	it('adds each URL hidden and shows it once its source has loaded', () => {
		const f = fakeMap();
		const shown: boolean[] = [];
		const swap = createSourceSwap(f.map, { ...OPTS, onshown: (s) => shown.push(s) });
		swap.set('a');
		expect(f.layers.get('fog-1')!['heatmap-opacity']).toBe(0);
		expect(shown).toEqual([]);
		f.load('fog-1');
		expect(f.layers.get('fog-1')!['heatmap-opacity']).toBe(1);
		expect(shown).toEqual([true]);
	});

	it('keeps the shown layer until the next one has loaded', () => {
		const f = fakeMap();
		const swap = createSourceSwap(f.map, OPTS);
		swap.set('a');
		f.load('fog-1');
		swap.set('b');
		expect([...f.layers.keys()]).toEqual(['fog-1', 'fog-2']);
		expect(f.layers.get('fog-2')!['heatmap-opacity']).toBe(0);
		f.load('fog-2');
		expect([...f.layers.keys()]).toEqual(['fog-2']);
		expect([...f.sources]).toEqual(['fog-2']);
		expect(f.layers.get('fog-2')!['heatmap-opacity']).toBe(1);
	});

	it('replaces a pending URL, and drops it on going back to the shown one', () => {
		const f = fakeMap();
		const swap = createSourceSwap(f.map, OPTS);
		swap.set('a');
		f.load('fog-1');
		swap.set('b');
		swap.set('c');
		expect([...f.layers.keys()]).toEqual(['fog-1', 'fog-3']);
		swap.set('a');
		expect([...f.layers.keys()]).toEqual(['fog-1']);
	});

	it("removes everything on '' and reports nothing shown", () => {
		const f = fakeMap();
		const shown: boolean[] = [];
		const swap = createSourceSwap(f.map, { ...OPTS, onshown: (s) => shown.push(s) });
		swap.set('a');
		f.load('fog-1');
		swap.set('b');
		swap.set('');
		expect(f.layers.size).toBe(0);
		expect(f.sources.size).toBe(0);
		expect(shown).toEqual([true, false]);
	});

	it('repaints both layers but keeps the pending one hidden', () => {
		const f = fakeMap();
		const swap = createSourceSwap(f.map, OPTS);
		swap.set('a');
		f.load('fog-1');
		swap.set('b');
		swap.paint({ 'heatmap-opacity': 0.8, 'heatmap-intensity': 2 });
		expect(f.layers.get('fog-1')).toMatchObject({ 'heatmap-opacity': 0.8, 'heatmap-intensity': 2 });
		expect(f.layers.get('fog-2')).toMatchObject({ 'heatmap-opacity': 0, 'heatmap-intensity': 2 });
		f.load('fog-2');
		expect(f.layers.get('fog-2')!['heatmap-opacity']).toBe(0.8);
	});

	it('detaches its handlers and layers on destroy', () => {
		const f = fakeMap();
		const swap = createSourceSwap(f.map, OPTS);
		swap.set('a');
		swap.destroy();
		expect(f.handlers).toHaveLength(0);
		expect(f.layers.size).toBe(0);
	});
});
