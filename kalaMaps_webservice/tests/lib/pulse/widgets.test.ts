import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { placeSheet } from '$lib/stores/places';
import { cellToLatLng, latLngToCell } from 'h3-js';
import PlacesMap from '$lib/components/pulse/widgets/PlacesMap.svelte';
import { trackPointsUrl } from '$lib/utils/trackPoints';
import { createKalaMap } from '$lib/utils/mapInit';
import RangeTotals from '$lib/components/pulse/widgets/RangeTotals.svelte';
import RoutineBlocks from '$lib/components/pulse/widgets/RoutineBlocks.svelte';
import {
	addWidget,
	buildPlan,
	columnCount,
	dropIndexFor,
	shouldMeasureOnMount,
	moveShown,
	measureState,
	partitionRuns,
	remeasureNeeded,
	hiddenWidgets,
	layoutEntries,
	layoutToStore,
	moveWidget,
	needsRoutine,
	parseEntry,
	partsParam,
	removeWidget,
	revealScroll,
	reorderWidget,
	resolveLayout,
	serializeLayout,
	setWidgetWidth,
	toggleWidgetWidth,
	unionNeeds,
	validateWidgetDefs
} from '$lib/components/pulse/layout';
import { WIDGET_DEFS, WIDGETS } from '$lib/components/pulse/registry';
import { rangeLabel } from '$lib/components/pulse/helpers';
import type { PulseWidgetCtx, PulseWidgetDef } from '$lib/components/pulse/types';

vi.mock('$lib/utils/mapInit', () => ({ createKalaMap: vi.fn() }));
vi.mock('$lib/utils/placeSuggest', () => ({
	suggestNames: async () => [],
	orderNames: (names: unknown[]) => names
}));
vi.mock('$lib/utils/trackPoints', () => ({
	DENSITY_FACTOR: 0.1,
	trackPointsUrl: vi.fn(() => 'http://h/{z}/{x}/{y}')
}));
// The fake map here has no style for the name layer.
vi.mock('$lib/utils/placeLabels', () => ({
	mountPlaceLabels: () => ({ set: () => {}, destroy: () => {} })
}));

const def = (o: Partial<PulseWidgetDef> & { id: string }): PulseWidgetDef => ({
	title: o.id,
	description: 'd',
	needs: [],
	defaultOn: true,
	order: 10,
	...o
});

// Default layout: b (wide), a, c, e. d is off by default.
const A = def({ id: 'a', order: 20 });
const B = def({ id: 'b', order: 10, wide: true });
const C = def({ id: 'c', order: 30, needs: ['routine'] });
const D = def({ id: 'd', order: 5, defaultOn: false, needs: ['speedBands'] });
const E = def({ id: 'e', order: 40, needs: ['detail', 'cellDiscovery'] });
const DEFS = [A, B, C, D, E];
const ids = (l: { def: PulseWidgetDef }[]) => l.map((w) => w.def.id);
const DEFAULT = ['b', 'a', 'c', 'e'];

describe('validateWidgetDefs', () => {
	it('accepts a valid set', () => {
		expect(() => validateWidgetDefs(DEFS)).not.toThrow();
	});
	it('rejects a duplicate id', () => {
		expect(() => validateWidgetDefs([A, def({ id: 'a' })])).toThrow(/twice/);
	});
	it('rejects an id that is not kebab-case', () => {
		for (const id of ['Records', 'a_b', '1a', '', 'a'.repeat(41), 'a:full'])
			expect(() => validateWidgetDefs([def({ id })])).toThrow(/kebab/);
	});
	it('rejects an unknown need and a missing description', () => {
		expect(() => validateWidgetDefs([def({ id: 'x', needs: ['cells' as never] })])).toThrow(
			/need/
		);
		expect(() => validateWidgetDefs([def({ id: 'x', description: '' })])).toThrow(/description/);
	});
});

describe('the widget files', () => {
	it('the registry holds one validated definition and component per file', () => {
		expect(WIDGETS.length).toBe(13);
		expect(() => validateWidgetDefs(WIDGET_DEFS)).not.toThrow();
		expect(WIDGETS.every((w) => typeof w.component === 'function')).toBe(true);
	});
	it('the default layout: order and widths, the places card in place of explored and usual places', () => {
		expect(resolveLayout(null, WIDGET_DEFS).map((w) => [w.def.id, w.full])).toEqual([
			['pulse-hero', true],
			['vehicle', true],
			['km-per-day', true],
			['day-trips', false],
			['range-totals', false],
			['records', false],
			['time-at-speed', false],
			['routine-score', false],
			['routine-blocks', false],
			['trips-vs-usual', false],
			['places-map', true]
		]);
	});
});

describe('parseEntry', () => {
	it('reads an id with an optional width', () => {
		expect(parseEntry('records')).toEqual({ id: 'records', width: null });
		expect(parseEntry('records:full')).toEqual({ id: 'records', width: 'full' });
		expect(parseEntry('km-per-day:col')).toEqual({ id: 'km-per-day', width: 'col' });
	});
	it('rejects anything else', () => {
		for (const e of ['records:wide', 'Records', 'a:', ':full', 'a:full:col', ''])
			expect(parseEntry(e)).toBeNull();
	});
});

describe('resolveLayout', () => {
	it('null gives the defaultOn widgets by order at their default width', () => {
		expect(resolveLayout(null, DEFS).map((w) => [w.def.id, w.full])).toEqual([
			['b', true],
			['a', false],
			['c', false],
			['e', false]
		]);
	});
	it('a saved list keeps its own order; a bare id takes the default width', () => {
		const l = resolveLayout(['e', 'b', 'a', 'd'], DEFS);
		expect(ids(l)).toEqual(['e', 'b', 'a', 'd']);
		expect(l.map((w) => w.full)).toEqual([false, true, false, false]);
	});
	it('an explicit width overrides the default either way', () => {
		const l = resolveLayout(['a:full', 'b:col'], DEFS);
		expect(l.map((w) => [w.def.id, w.full])).toEqual([
			['a', true],
			['b', false]
		]);
	});
	it('drops unknown ids, malformed entries and repeats (the first wins)', () => {
		const l = resolveLayout(['a', 'zz', 'a:full', 'c:bogus', 'c', 'c:full'], DEFS);
		expect(l.map((w) => [w.def.id, w.full])).toEqual([
			['a', false],
			['c', false]
		]);
	});
	it('an empty list shows nothing; null does not', () => {
		expect(resolveLayout([], DEFS)).toEqual([]);
		expect(resolveLayout(null, DEFS)).not.toEqual([]);
	});
	it('a widget added later is hidden for a saved layout, shown by default when defaultOn', () => {
		const added = def({ id: 'new', order: 99 });
		const all = [...DEFS, added];
		expect(ids(resolveLayout(['a'], all))).toEqual(['a']);
		expect(hiddenWidgets(resolveLayout(['a'], all), all).map((d) => d.id)).toContain('new');
		expect(ids(resolveLayout(null, all))).toContain('new');
	});
});

describe('serialising', () => {
	it('writes a suffix only where the width differs from the default', () => {
		expect(serializeLayout(resolveLayout(['b:full', 'b:col', 'a:col', 'c:full'], DEFS))).toEqual([
			'b',
			'a',
			'c:full'
		]);
		expect(serializeLayout(resolveLayout(['b:col', 'a:full'], DEFS))).toEqual(['b:col', 'a:full']);
	});
	it('round-trips through resolveLayout', () => {
		const list = ['e', 'b:col', 'a:full', 'd'];
		expect(serializeLayout(resolveLayout(list, DEFS))).toEqual(list);
	});
});

describe('layout edits', () => {
	it('lists the hidden widgets in default order', () => {
		expect(hiddenWidgets(resolveLayout(['a', 'c'], DEFS), DEFS).map((d) => d.id)).toEqual([
			'd',
			'b',
			'e'
		]);
	});
	it('removes and adds on the materialised default', () => {
		expect(removeWidget(null, DEFS, 'a')).toEqual(['b', 'c', 'e']);
		expect(addWidget(null, DEFS, 'd')).toEqual([...DEFAULT, 'd']);
		expect(addWidget(['a'], DEFS, 'a')).toEqual(['a']);
		expect(addWidget(['a'], DEFS, 'nope')).toEqual(['a']);
		expect(addWidget(['a'], DEFS, 'b')).toEqual(['a', 'b']);
	});
	it('moves one place in list order, areas being gone', () => {
		expect(moveWidget(null, DEFS, 'a', -1)).toEqual(['a', 'b', 'c', 'e']);
		expect(moveWidget(null, DEFS, 'b', -1)).toEqual(DEFAULT);
		expect(moveWidget(null, DEFS, 'e', 1)).toEqual(DEFAULT);
		expect(moveWidget(null, DEFS, 'c', 1)).toEqual(['b', 'a', 'e', 'c']);
		expect(moveWidget(['a', 'c', 'b:col'], DEFS, 'b', -1)).toEqual(['a', 'b:col', 'c']);
	});
	it('keeps a widget width when it moves', () => {
		expect(moveWidget(['a:full', 'c'], DEFS, 'a', 1)).toEqual(['c', 'a:full']);
	});
});

describe('reorderWidget (a drop)', () => {
	it('lands at an index of the list without the dragged widget', () => {
		expect(reorderWidget(null, DEFS, 'e', 0)).toEqual(['e', 'b', 'a', 'c']);
		expect(reorderWidget(null, DEFS, 'b', 3)).toEqual(['a', 'c', 'e', 'b']);
		expect(reorderWidget(null, DEFS, 'a', 2)).toEqual(['b', 'c', 'a', 'e']);
	});
	it('clamps the index and ignores an unknown id', () => {
		expect(reorderWidget(null, DEFS, 'b', 99)).toEqual(['a', 'c', 'e', 'b']);
		expect(reorderWidget(null, DEFS, 'e', -4)).toEqual(['e', 'b', 'a', 'c']);
		expect(reorderWidget(null, DEFS, 'zz', 1)).toEqual(DEFAULT);
	});
	it('dropping where it already is changes nothing', () => {
		expect(reorderWidget(null, DEFS, 'a', 1)).toEqual(DEFAULT);
		expect(layoutToStore(reorderWidget(null, DEFS, 'a', 1), DEFS)).toBeNull();
	});
	it('keeps the explicit widths', () => {
		expect(reorderWidget(['a:full', 'c', 'e'], DEFS, 'a', 2)).toEqual(['c', 'e', 'a:full']);
	});
});

describe('width toggle', () => {
	it('flips a widget between full and column', () => {
		expect(toggleWidgetWidth(null, DEFS, 'a')).toEqual(['b', 'a:full', 'c', 'e']);
		expect(toggleWidgetWidth(null, DEFS, 'b')).toEqual(['b:col', 'a', 'c', 'e']);
	});
	it('toggling twice returns to the plain id', () => {
		expect(toggleWidgetWidth(toggleWidgetWidth(null, DEFS, 'a'), DEFS, 'a')).toEqual(DEFAULT);
	});
	it('setWidgetWidth to the default width writes no suffix', () => {
		expect(setWidgetWidth(['a:full'], DEFS, 'a', false)).toEqual(['a']);
		expect(setWidgetWidth(['a'], DEFS, 'a', true)).toEqual(['a:full']);
	});
});

describe('layoutToStore', () => {
	it('stores null for the default layout, widths included', () => {
		expect(layoutToStore(null, DEFS)).toBeNull();
		expect(layoutToStore(DEFAULT, DEFS)).toBeNull();
		expect(layoutToStore(['b:full', 'a:col', 'c', 'e'], DEFS)).toBeNull();
		expect(layoutToStore(moveWidget(null, DEFS, 'b', -1), DEFS)).toBeNull();
	});
	it('stores the list once the order, the set or a width differs, empty included', () => {
		expect(layoutToStore(['a', 'b', 'c', 'e'], DEFS)).toEqual(['a', 'b', 'c', 'e']);
		expect(layoutToStore(removeWidget(null, DEFS, 'a'), DEFS)).toEqual(['b', 'c', 'e']);
		expect(layoutToStore(toggleWidgetWidth(null, DEFS, 'a'), DEFS)).toEqual([
			'b',
			'a:full',
			'c',
			'e'
		]);
		expect(layoutToStore([], DEFS)).toEqual([]);
	});
	it('layoutEntries materialises the default', () => {
		expect(layoutEntries(null, DEFS)).toEqual(DEFAULT);
	});
});

describe('needs and query gating', () => {
	const shown = (...i: string[]) => resolveLayout(i, DEFS);
	it('unions the needs of the shown widgets', () => {
		expect([...unionNeeds(shown('a', 'c', 'e'))].sort()).toEqual([
			'cellDiscovery',
			'detail',
			'routine'
		]);
		expect(unionNeeds([]).size).toBe(0);
	});
	it('asks for the optional parts only', () => {
		expect(partsParam(unionNeeds(shown('a', 'c')))).toBe('');
		expect(partsParam(unionNeeds(shown('d')))).toBe('speedBands');
		expect(partsParam(unionNeeds(shown('d', 'e')))).toBe('speedBands,cellDiscovery');
	});
	it('requests the routine only while a shown widget needs it', () => {
		expect(needsRoutine(unionNeeds(shown('a', 'c')))).toBe(true);
		expect(needsRoutine(unionNeeds(shown('a', 'e')))).toBe(false);
		expect(needsRoutine(unionNeeds(shown()))).toBe(false);
	});
	it('on the real widgets: the hero reads new cells, the routine cards the routine', () => {
		const all = resolveLayout(null, WIDGET_DEFS);
		const without = (...x: string[]) => all.filter((w) => !x.includes(w.def.id));
		const routineIds = [
			'routine-score',
			'routine-blocks',
			'trips-vs-usual',
			'usual-places'
		];
		expect(needsRoutine(unionNeeds(all))).toBe(true);
		expect(needsRoutine(unionNeeds(without(...routineIds)))).toBe(false);
		expect(needsRoutine(unionNeeds(without(...routineIds.slice(1))))).toBe(true);
		expect(partsParam(unionNeeds(all))).toBe('speedBands,cellDiscovery');
		expect(partsParam(unionNeeds(without('time-at-speed')))).toBe('cellDiscovery');
		expect(partsParam(unionNeeds(without('time-at-speed', 'explored')))).toBe('cellDiscovery');
		expect(partsParam(unionNeeds(without('time-at-speed', 'explored', 'pulse-hero')))).toBe('');
	});
});

// ── columns ────────────────────────────────────────────────────────────────

const sumOf = (w: number[], run: number[]) => run.reduce((a, i) => a + w[i], 0);
const maxRun = (w: number[], runs: number[][]) => Math.max(...runs.map((r) => sumOf(w, r)));

/** Every way to cut n items into exactly m contiguous non-empty runs, for the optimum. */
function bestMax(w: number[], m: number): number {
	let best = Infinity;
	const go = (from: number, left: number, cur: number) => {
		if (left === 1) return void (best = Math.min(best, Math.max(cur, w.slice(from).reduce((a, b) => a + b, 0))));
		for (let cut = from + 1; cut <= w.length - (left - 1); cut++)
			go(cut, left - 1, Math.max(cur, w.slice(from, cut).reduce((a, b) => a + b, 0)));
	};
	go(0, m, 0);
	return best;
}

describe('columnCount', () => {
	it('is the number of 380 px columns that fit with the 14 px gaps, at least 1', () => {
		expect(columnCount(0)).toBe(1);
		expect(columnCount(370)).toBe(1);
		expect(columnCount(773)).toBe(1);
		expect(columnCount(774)).toBe(2);
		expect(columnCount(1084)).toBe(2);
		expect(columnCount(1167)).toBe(2);
		expect(columnCount(1168)).toBe(3);
		expect(columnCount(1204)).toBe(3);
	});
});

describe('partitionRuns', () => {
	it('keeps the order, contiguous, covering every index once', () => {
		const runs = partitionRuns([5, 1, 8, 2, 2, 9, 3], 3);
		expect(runs.flat()).toEqual([0, 1, 2, 3, 4, 5, 6]);
		for (const r of runs) expect(r.every((v, i) => i === 0 || v === r[i - 1] + 1)).toBe(true);
	});
	it('minimises the tallest run (against brute force on small cases)', () => {
		const cases = [
			[5, 1, 8, 2, 2, 9, 3],
			[3, 3, 3, 3],
			[10, 1, 1, 1, 1, 10],
			[1, 2, 3, 4, 5, 6, 7, 8, 9],
			[7, 0, 0, 7, 3],
			[4, 4, 4, 4, 4, 4, 4]
		];
		for (const w of cases)
			for (const k of [1, 2, 3, 4]) {
				const runs = partitionRuns(w, k);
				expect(runs.length).toBe(Math.min(k, w.length));
				expect(maxRun(w, runs)).toBe(bestMax(w, runs.length));
			}
	});
	it('k = 1 is one run; more columns than cards gives one card each; empty is empty', () => {
		expect(partitionRuns([4, 5, 6], 1)).toEqual([[0, 1, 2]]);
		expect(partitionRuns([4, 5, 6], 5)).toEqual([[0], [1], [2]]);
		expect(partitionRuns([], 3)).toEqual([]);
	});
});

describe('buildPlan', () => {
	const w = (id: string, full = false) => ({ def: def({ id }), full });
	const idsIn = (b: ReturnType<typeof buildPlan>[number]) =>
		b.kind === 'full' ? b.item.def.id : b.columns.map((c) => c.map((x) => x.def.id));

	it('cuts at each full-width widget and splits the runs between into k columns', () => {
		const list = [w('a'), w('b'), w('h', true), w('c'), w('d'), w('e'), w('f', true)];
		const plan = buildPlan(list, { a: 100, b: 100, c: 100, d: 100, e: 300 }, 2);
		expect(plan.map(idsIn)).toEqual([[['a'], ['b']], 'h', [['c', 'd'], ['e']], 'f']);
	});
	it('keeps the list order down the columns', () => {
		const list = ['a', 'b', 'c', 'd', 'e'].map((i) => w(i));
		const plan = buildPlan(list, { a: 50, b: 300, c: 50, d: 50, e: 50 }, 2);
		expect(plan.flatMap((b) => (b.kind === 'cols' ? b.columns.flat().map((x) => x.def.id) : []))).toEqual([
			'a',
			'b',
			'c',
			'd',
			'e'
		]);
		expect(idsIn(plan[0])).toEqual([['a', 'b'], ['c', 'd', 'e']]);
	});
	it('uses one column on a phone, and a count split before anything is measured', () => {
		const list = ['a', 'b', 'c', 'd'].map((i) => w(i));
		expect(idsIn(buildPlan(list, {}, 1)[0])).toEqual([['a', 'b', 'c', 'd']]);
		expect(idsIn(buildPlan(list, {}, 2)[0])).toEqual([
			['a', 'b'],
			['c', 'd']
		]);
	});
	it('gives an empty widget no weight and survives an empty list', () => {
		const list = ['a', 'b', 'c'].map((i) => w(i));
		expect(buildPlan([], {}, 3)).toEqual([]);
const b = buildPlan(list, { a: 100, b: 0, c: 100 }, 2)[0];
		expect(b.kind === 'cols' && b.columns.flat().map((x) => x.def.id)).toEqual(['a', 'b', 'c']);
		expect(b.kind === 'cols' && b.columns.length).toBe(2);
	});
	it('keys column blocks by ordinal and full-width blocks by their widget', () => {
		const list = [w('a'), w('h', true), w('c')];
		expect(buildPlan(list, {}, 2).map((b) => b.key)).toEqual(['c:0', 'f:h', 'c:1']);
	});
});

describe('when the split is recomputed', () => {
	const shown = resolveLayout(null, DEFS);
	const st = (
		o: Partial<{
			shown: ReturnType<typeof resolveLayout>;
			editing: boolean;
			k: number;
			device: string | null;
			range: number;
			settled: boolean;
		}> = {}
	) => {
		const a = { shown, editing: false, k: 2, device: 'd:1', range: 7, settled: true, ...o };
		return measureState(a.shown, a.editing, a.k, a.device, a.range, a.settled);
	};
	it('on the first look at settled data', () => {
		expect(remeasureNeeded(null, st())).toBe(true);
	});
	it('on a layout, edit-mode, column-count, device or range change', () => {
		const base = st();
		expect(remeasureNeeded(base, st({ shown: resolveLayout(['a', 'c'], DEFS) }))).toBe(true);
		expect(remeasureNeeded(base, st({ shown: toggleShown() }))).toBe(true);
		expect(remeasureNeeded(base, st({ editing: true }))).toBe(true);
		expect(remeasureNeeded(base, st({ k: 3 }))).toBe(true);
		expect(remeasureNeeded(base, st({ device: 'd:2' }))).toBe(true);
		expect(remeasureNeeded(base, st({ range: 14 }))).toBe(true);
	});
	it('when the data settles, not when it starts loading', () => {
		expect(remeasureNeeded(st({ settled: false }), st({ settled: true }))).toBe(true);
		expect(remeasureNeeded(st({ settled: true }), st({ settled: false }))).toBe(false);
	});
	it('never while unsettled: no split from empty cards, whatever else changed', () => {
		const u = (o = {}) => st({ settled: false, ...o });
		expect(remeasureNeeded(null, u())).toBe(false);
		expect(remeasureNeeded(st(), u({ device: 'd:2' }))).toBe(false);
		expect(remeasureNeeded(u(), u({ range: 14 }))).toBe(false);
		expect(remeasureNeeded(u(), u({ k: 3 }))).toBe(false);
		// the change made while unsettled is picked up when the data settles
		expect(remeasureNeeded(u({ device: 'd:2' }), st({ device: 'd:2' }))).toBe(true);
	});
	it('not on anything else: the same state is the same, so a day pick or hover moves nothing', () => {
		expect(remeasureNeeded(st(), st())).toBe(false);
		expect(remeasureNeeded(st({ settled: false }), st({ settled: false }))).toBe(false);
	});
	function toggleShown() {
		return resolveLayout(['b:col', 'a', 'c', 'e'], DEFS);
	}
});

describe('plan identity and placement', () => {
	const w = (id: string, full = false) => ({ def: def({ id }), full });
	const H = { a: 100, b: 100, c: 100, d: 100, e: 100 };

	it('always renders k columns: a short run leaves the trailing ones empty', () => {
		const lone = buildPlan([w('h', true), w('a'), w('f', true)], H, 3);
		const b = lone[1];
		expect(b.kind === 'cols' && b.columns.map((c) => c.map((x) => x.def.id))).toEqual([['a'], [], []]);
		const two = buildPlan([w('a'), w('b')], H, 3)[0];
		expect(two.kind === 'cols' && two.columns.length).toBe(3);
	});
	it('a reorder inside a block keeps its key and the cards that stay in their column', () => {
		const list = ['a', 'b', 'c', 'd'].map((i) => w(i));
		const col = (p: ReturnType<typeof buildPlan>) => {
			const b = p[0];
			return b.kind === 'cols' ? b.columns.map((c) => c.map((x) => x.def.id)) : [];
		};
		const before = buildPlan(list, H, 2);
		const after = buildPlan(moveShown(list, 'a', 3), H, 2); // b c d a
		expect(before[0].key).toBe(after[0].key);
		expect(col(before)).toEqual([['a', 'b'], ['c', 'd']]);
		expect(col(after)).toEqual([['b', 'c'], ['d', 'a']]);
	});
	it('moveShown lands at an index of the list without the card', () => {
		const list = ['a', 'b', 'c'].map((i) => w(i));
		expect(moveShown(list, 'a', 2).map((x) => x.def.id)).toEqual(['b', 'c', 'a']);
		expect(moveShown(list, 'c', 0).map((x) => x.def.id)).toEqual(['c', 'a', 'b']);
		expect(moveShown(list, 'zz', 0).map((x) => x.def.id)).toEqual(['a', 'b', 'c']);
	});
	it('a full-width card removed or swapped above a block keeps the block key and members', () => {
		const rest = ['a', 'b', 'c', 'd'].map((i) => w(i));
		const members = (p: ReturnType<typeof buildPlan>) => {
			const b = p.find((x) => x.kind === 'cols');
			return b?.kind === 'cols' ? [b.key, b.columns.map((c) => c.map((x) => x.def.id))] : null;
		};
		const withFull = buildPlan([w('h', true), ...rest], H, 2);
		expect(members(buildPlan(rest, H, 2))).toEqual(members(withFull)); // removed
		expect(members(buildPlan([w('x', true), ...rest], H, 2))).toEqual(members(withFull)); // another full card in its place
	});
	it('no widget id can collide with a block key', () => {
		const plan = buildPlan([w('start'), w('h', true), w('c0'), w('f')], H, 2);
		const keys = plan.map((b) => b.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys).toEqual(['c:0', 'f:h', 'c:1']);
	});
});

describe('the insert line and the drop index', () => {
	const ids = ['a', 'b', 'c', 'd'];
	it('is before a target for its top half and after it for its bottom half', () => {
		expect(dropIndexFor(ids, 'a', { id: 'c', after: false })).toBe(1); // b a c d
		expect(dropIndexFor(ids, 'a', { id: 'c', after: true })).toBe(2); // b c a d
		expect(dropIndexFor(ids, 'd', { id: 'b', after: false })).toBe(1);
	});
	it('is null, so no line and no change, for the own slot and for the index it already has', () => {
		expect(dropIndexFor(ids, 'b', { id: 'b', after: true })).toBeNull();
		expect(dropIndexFor(ids, 'b', { id: 'a', after: true })).toBeNull(); // already right after a
		expect(dropIndexFor(ids, 'b', { id: 'c', after: false })).toBeNull(); // already right before c
		expect(dropIndexFor(ids, 'b', { id: 'zz', after: false })).toBeNull();
	});
	it('agrees with reorderWidget: the index it gives lands the card there', () => {
		const t = { id: 'c', after: true };
		const i = dropIndexFor(DEFAULT, 'b', t);
		expect(reorderWidget(null, DEFS, 'b', i!).map((e) => e.split(':')[0])).toEqual([
			'a',
			'c',
			'b',
			'e'
		]);
	});
});

describe('measuring on mount', () => {
	it('only when a measurement was skipped, the container is back and the data has settled', () => {
		expect(shouldMeasureOnMount(true, true, true)).toBe(true);
		expect(shouldMeasureOnMount(false, true, true)).toBe(false); // a return keeps the split
		expect(shouldMeasureOnMount(true, false, true)).toBe(false);
		expect(shouldMeasureOnMount(true, true, false)).toBe(false); // the settle measures instead
	});
});

describe('block keys when a full-width card is added', () => {
	const w = (id: string, full = false) => ({ def: def({ id }), full });
	it('a full card added between two column blocks renumbers the later ones', () => {
		const H2 = { a: 100, b: 100, c: 100, d: 100 };
		const before = buildPlan(['a', 'b', 'c', 'd'].map((i) => w(i)), H2, 2).map((b) => b.key);
		const after = buildPlan([w('a'), w('b'), w('h', true), w('c'), w('d')], H2, 2).map((b) => b.key);
		expect(before).toEqual(['c:0']);
		expect(after).toEqual(['c:0', 'f:h', 'c:1']);
	});
});


describe('revealScroll', () => {
	const box = { top: 60, bottom: 860 };
	it('leaves a card whose top is in view alone, even one crossing the bottom edge', () => {
		expect(revealScroll({ top: 400, height: 300 }, box, 900)).toBeNull();
		expect(revealScroll({ top: 700, height: 300 }, box, 900)).toBeNull();
	});
	it('aligns the top of a card taller than the area, so its title stays in view', () => {
		expect(revealScroll({ top: -200, height: 2000 }, box, 900)).toBe('start');
		expect(revealScroll({ top: 400, height: 2000 }, box, 900)).toBeNull();
	});
	it('scrolls the least for a card whose top is above, or too near the bottom', () => {
		expect(revealScroll({ top: 10, height: 300 }, box, 900)).toBe('nearest');
		expect(revealScroll({ top: 830, height: 300 }, box, 900)).toBe('nearest');
	});
	it('clips the area to the viewport', () => {
		expect(revealScroll({ top: 760, height: 300 }, { top: -50, bottom: 2000 }, 800)).toBe(
			'nearest'
		);
	});
});

describe('full days card', () => {
	afterEach(cleanup);
	const days = Array.from({ length: 7 }, (_, i) => `2026-03-0${i + 1}`);
	/** `driven`: indices of the days with a drive; the last one is today. */
	const show = (driven: number[], loaded = true) =>
		render(RangeTotals, {
			ctx: {
				days,
				todayLabel: days[6],
				detail: loaded ? {} : null,
				byDay: driven.map((i) => ({ day: days[i], trips: 1, distanceM: 1000, movingS: 600 }))
			} as unknown as PulseWidgetCtx
		}).container;

	it('says in one line that the full days had no drive, whatever today had', () => {
		const card = show([6]);
		expect(card.textContent).toContain('No drives in the last 6 full days.');
		expect(card.querySelector('.stat')).toBeNull();
	});
	it('does not claim it before the days are read', () => {
		expect(show([], false).textContent).not.toContain('No drives');
	});
	it('shows the streak from two days on', () => {
		expect(show([5]).querySelector('.streak')).toBeNull();
		expect(show([5, 6]).querySelector('.streak')?.textContent).toContain('2 days');
	});
});

describe('rangeLabel', () => {
	it('names the range a tile follows, in the unit the page shows', () => {
		expect(rangeLabel(7)).toBe('7 d');
		expect(rangeLabel(30)).toBe('30 d');
	});
});

describe('routine by time of day', () => {
	afterEach(cleanup);

	const card = (unscored: [number, number][]) => {
		const scores = [Array<number | null>(24).fill(null)];
		scores[0][1] = 1;
		const ctx = {
			day: '2026-12-01',
			routine: { hourly: { days: ['2026-12-01'], scores, unscored } }
		} as unknown as PulseWidgetCtx;
		return render(RoutineBlocks, { props: { ctx } }).container;
	};
	const cells = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.cell')];

	it('tells a logged hour without a usual from one that is not logged', () => {
		const el = card([[0, 2]]);
		const [none, scored, bare] = cells(el);
		expect(none.title).toContain('not logged');
		expect(none.style.background).toBe('');
		expect(scored.title).toContain('100 %');
		expect(bare.title).toContain('logged, no usual yet');
		expect(bare.style.background).toBe('var(--km-border-loud)');
		expect(el.querySelector('.key')!.textContent).toContain('logged, no usual yet');
	});

	it('has no key entry for it while there is none', () => {
		expect(card([]).querySelector('.key')!.textContent).not.toContain('no usual');
	});
});

describe('places map camera', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const cell = latLngToCell(47.3, 8.5, 9);
	// Two stays at one invented spot, today's drive between them.
	const stays = () => {
		const now = Date.now();
		return [
			[8.6, 47.4, now - 7_200_000, now - 3_600_000, 3600, null, now - 3_600_000],
			[8.6, 47.4, now - 1_800_000, null, null, null, null]
		];
	};

	async function mount(body: { stays: unknown[]; newCells: string[] }) {
		const gesture = { enable: vi.fn(), disable: vi.fn() };
		const map = {
			// The style "loads" on the next microtask.
			on: (ev: string, a: unknown) => {
				if (ev === 'load') queueMicrotask(a as () => void);
			},
			addSource: vi.fn(),
			removeSource: vi.fn(),
			addLayer: vi.fn(),
			getSource: () => ({ setData: vi.fn() }),
			getStyle: () => ({
				layers: [
					{ id: 'water', type: 'symbol' },
					{ id: 'road', type: 'line' },
					{ id: 'town', type: 'symbol' }
				]
			}),
			getLayer: vi.fn(),
			setPaintProperty: vi.fn(),
			setLayoutProperty: vi.fn(),
			removeLayer: vi.fn(),
			off: vi.fn(),
			areTilesLoaded: () => false,
			getCanvas: () => ({ style: {} }),
			resize: vi.fn(),
			remove: vi.fn(),
			scrollZoom: gesture,
			dragPan: gesture,
			touchZoomRotate: gesture,
			jumpTo: vi.fn(),
			fitBounds: vi.fn(),
			triggerRepaint: vi.fn()
		};
		vi.mocked(createKalaMap).mockReturnValue(map as never);
		const fetchMock = vi.fn(async (url: string) => ({
			ok: true,
			json: async () =>
				url.startsWith('/api/pulse/')
					? { newCells: body.newCells, newPrev: 0, totalEver: 1 }
					: url.startsWith('/api/places/stays')
						? { stays: body.stays }
						: url === '/api/places'
							? { places: [] }
							: { dismissed: [] }
		}));
		vi.stubGlobal('fetch', fetchMock);
		// The map is built once its element comes near the view.
		vi.stubGlobal(
			'IntersectionObserver',
			class {
				constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
				observe = () => this.seen([{ isIntersecting: true }]);
				disconnect = () => {};
			}
		);
		const ctx = () =>
			({ device: { key: 's:1', name: 'd' }, tz: 'UTC', range: 7 }) as unknown as PulseWidgetCtx;
		const view = render(PlacesMap, { props: { ctx: ctx() } });
		const settle = async () => {
			await vi.dynamicImportSettled();
			await new Promise((r) => setTimeout(r));
			await tick();
		};
		await settle();
		return { map, view, ctx, fetchMock, settle };
	}

	it('fits the new ground while there is no known place', async () => {
		const { map, view, ctx, fetchMock, settle } = await mount({ stays: [], newCells: [cell] });
		expect(map.fitBounds).toHaveBeenCalledOnce();
		const [[[w, s], [e, n]]] = map.fitBounds.mock.calls[0];
		const [lat, lon] = cellToLatLng(cell);
		expect(w).toBeLessThan(lon);
		expect(e).toBeGreaterThan(lon);
		expect(s).toBeLessThan(lat);
		expect(n).toBeGreaterThan(lat);
		// The page re-creates ctx on every live fix: same device, zone and range.
		await view.rerender({ ctx: ctx() });
		await settle();
		// Beside the widget's own read stands the one of the user's named places.
		const reads = fetchMock.mock.calls.filter(([u]) => u !== '/api/places');
		// The new ground, the stays and the dismissed ones, each once.
		expect(reads).toHaveLength(3);
		const stayed = reads.map(([u]) => u).filter((u) => u.startsWith('/api/places/stays'));
		expect(stayed[0]).toMatch(/\?device=s%3A1&from=\d{4}-[^&]+&to=\d{4}-/);
		expect(map.fitBounds).toHaveBeenCalledOnce();
	});

	it('goes to the place when there is one, not to the new ground', async () => {
		const { map } = await mount({ stays: stays(), newCells: [cell] });
		expect(map.jumpTo).toHaveBeenCalledOnce();
		expect(map.fitBounds).not.toHaveBeenCalled();
	});

	it('lays the fog of everywhere the device has been under the closing labels', async () => {
		const { map } = await mount({ stays: stays(), newCells: [] });
		const [[, refs, from]] = vi.mocked(trackPointsUrl).mock.calls;
		expect(refs).toEqual([{ serverId: 's', deviceId: 1 }]);
		expect(from).toEqual(new Date(0));
		const cover = map.addLayer.mock.calls.find(([l]) => l.id === 'fog-cover');
		expect(cover?.[1]).toBe('town');
	});

	it('shows the suggested word in italics, never a number, and fills the sheet with it', async () => {
		const day = 86_400_000;
		const night = new Date().setUTCHours(0, 0, 0, 0) - 4 * day;
		const nights = [0, 1, 2].map((n) => {
			const from = night + n * day - 4 * 3_600_000;
			return [8.6, 47.4, from, from + 12 * 3_600_000, 43_200, null, from + 12 * 3_600_000];
		});
		const { view } = await mount({ stays: nights, newCells: [] });
		expect(view.container.querySelector('.guess')?.textContent).toBe('Home');
		for (const el of view.container.querySelectorAll('.kv, .row'))
			expect(el.textContent).not.toMatch(/place \d/);
		await fireEvent.click(view.getByRole('button', { name: 'Name this place' }));
		expect(get(placeSheet)?.draft).toMatchObject({ name: 'Home', icon: 'home' });
		placeSheet.set(null);
	});

	it('says that there are no places while the device has stayed nowhere', async () => {
		const { view } = await mount({ stays: [], newCells: [] });
		view.getByText('No places yet. They appear once the device has stayed somewhere.');
	});

	it('says that there were no drives where the stays have none', async () => {
		const long = Date.now() - 200 * 86_400_000;
		const { view } = await mount({
			stays: [[8.6, 47.4, long, long + 3_600_000, 3600, null, long + 3_600_000]],
			newCells: []
		});
		view.getByText('No drives in this range or the 56 days before.');
	});

	it('leaves the view with neither', async () => {
		const { map } = await mount({ stays: [], newCells: [] });
		expect(map.jumpTo).not.toHaveBeenCalled();
		expect(map.fitBounds).not.toHaveBeenCalled();
	});
});
