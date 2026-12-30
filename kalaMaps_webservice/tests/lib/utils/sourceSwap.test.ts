import { describe, it, expect, vi } from 'vitest';
import { FADE, VIEW_CAP_MS } from '$lib/utils/fade';
import { createSourceSwap, type SwapMap } from '$lib/utils/sourceSwap';

/** The parts of a MapLibre map the swap uses; load(id) marks a source loaded. */
function fakeMap() {
	const layers = new Map<string, Record<string, unknown>>();
	const sources = new Map<string, { roundZoom: boolean }>();
	const asked: boolean[] = [];
	const loaded = new Set<string>();
	const handlers: (() => void)[] = [];
	/** Sources asked about that are not there, which MapLibre reports as an error. */
	const missing: string[] = [];
	const fire = () => {
		for (const fn of [...handlers]) fn();
	};
	const map = {
		addSource: (id: string) => sources.set(id, { roundZoom: false }),
		// MapLibre 3.6 fires sourcedata from inside removeSource.
		removeSource: (id: string) => {
			sources.delete(id);
			loaded.delete(id);
			fire();
		},
		getSource: (id: string) => sources.get(id),
		addLayer: (spec: { id: string; source: string; paint: Record<string, unknown> }) => {
			// What a source asks for once its layer is there.
			asked.push(sources.get(spec.source)!.roundZoom);
			layers.set(spec.id, { ...spec.paint });
		},
		removeLayer: (id: string) => layers.delete(id),
		getLayer: (id: string) => (layers.has(id) ? { id, type: 'heatmap' } : undefined),
		setPaintProperty: (id: string, k: string, v: unknown) => (layers.get(id)![k] = v),
		getPaintProperty: (id: string, k: string) => layers.get(id)?.[k],
		isSourceLoaded: (id: string) => {
			if (!sources.has(id)) missing.push(id);
			return loaded.has(id);
		},
		on: (_: string, fn: () => void) => handlers.push(fn),
		off: (_: string, fn: () => void) => handlers.splice(handlers.indexOf(fn), 1)
	};
	return {
		map: map as unknown as SwapMap,
		layers,
		sources,
		asked,
		handlers,
		missing,
		load(id: string) {
			loaded.add(id);
			fire();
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
	it('shows the first URL at once, to fill tile by tile', () => {
		const f = fakeMap();
		const shown: boolean[] = [];
		const swap = createSourceSwap(f.map, { ...OPTS, onshown: (s) => shown.push(s) });
		swap.set('a');
		expect(f.layers.get('fog-1')!['heatmap-opacity']).toBe(1);
		expect(shown).toEqual([true]);
		expect(swap.loading).toBe(true);
		f.load('fog-1');
		expect(swap.loading).toBe(false);
		expect(shown).toEqual([true]);
	});

	it('shows a later URL tile by tile once its view has taken too long', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap();
			const swap = createSourceSwap(f.map, OPTS);
			swap.set('a');
			f.load('fog-1');
			swap.set('b');
			vi.advanceTimersByTime(VIEW_CAP_MS - 1);
			expect(swap.shown).toBe('fog-1');
			vi.advanceTimersByTime(1);
			expect(swap.shown).toBe('fog-2');
			expect([...f.layers.keys()]).toEqual(['fog-2']);
			expect(f.layers.get('fog-2')!['heatmap-opacity']).toBe(1);
			expect(swap.loading).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves no cap behind for a URL that is dropped', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap();
			const swap = createSourceSwap(f.map, OPTS);
			swap.set('a');
			swap.set('b');
			swap.set('a');
			vi.advanceTimersByTime(VIEW_CAP_MS);
			expect([...f.layers.keys()]).toEqual(['fog-1']);
			swap.set('c');
			swap.destroy();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('names the layer being shown, and none once it is put away', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap();
			const swap = createSourceSwap(f.map, OPTS);
			expect(swap.shown).toBeNull();
			swap.set('a');
			f.load('fog-1');
			swap.set('b');
			expect(swap.shown).toBe('fog-1');
			f.load('fog-2');
			expect(swap.shown).toBe('fog-2');
			swap.set('');
			expect(swap.shown).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('sets the rounded zoom before anything can ask for a tile', () => {
		const f = fakeMap();
		createSourceSwap(f.map, { ...OPTS, roundZoom: true }).set('a');
		createSourceSwap(f.map, OPTS).set('b');
		expect(f.asked).toEqual([true, false]);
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
		expect([...f.sources.keys()]).toEqual(['fog-2']);
		expect(f.layers.get('fog-2')!['heatmap-opacity']).toBe(1);
	});

	it('shows the second URL once the first is removed, never reporting nothing shown', () => {
		const f = fakeMap();
		const onshown = vi.fn();
		const swap = createSourceSwap(f.map, { ...OPTS, onshown });
		swap.set('a');
		f.load('fog-1');
		swap.set('b');
		onshown.mockClear();
		f.load('fog-2');
		expect(swap.shown).toBe('fog-2');
		expect(onshown.mock.calls).toEqual([[true]]);
	});

	it('asks nothing about a source removed before it has loaded', () => {
		const f = fakeMap();
		const swap = createSourceSwap(f.map, OPTS);
		swap.set('a');
		swap.set('b');
		swap.set('c');
		expect([...f.sources.keys()]).toEqual(['fog-1', 'fog-3']);
		expect(f.missing).toEqual([]);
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

	it("fades out on '', removes everything after, and reports nothing shown", () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap();
			const shown: boolean[] = [];
			const swap = createSourceSwap(f.map, { ...OPTS, onshown: (s) => shown.push(s) });
			swap.set('a');
			f.load('fog-1');
			swap.set('b');
			swap.set('');
			expect([...f.layers.keys()]).toEqual(['fog-1']);
			expect(f.layers.get('fog-1')).toMatchObject({
				'heatmap-opacity': 0,
				'heatmap-opacity-transition': { duration: FADE.ms, delay: 0 }
			});
			expect(shown).toEqual([true, false]);
			vi.advanceTimersByTime(FADE.ms);
			expect(f.layers.size).toBe(0);
			expect(f.sources.size).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a URL shown while one fades out replaces it at once', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap();
			const swap = createSourceSwap(f.map, OPTS);
			swap.set('a');
			f.load('fog-1');
			swap.set('');
			swap.set('b');
			f.load('fog-2');
			expect([...f.layers.keys()]).toEqual(['fog-2']);
			vi.advanceTimersByTime(FADE.ms);
			expect([...f.layers.keys()]).toEqual(['fog-2']);
			swap.destroy();
			expect(f.layers.size + f.sources.size + f.handlers.length).toBe(0);
		} finally {
			vi.useRealTimers();
		}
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
