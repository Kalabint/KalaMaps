import { describe, it, expect } from 'vitest';
import {
	addWidget,
	hiddenWidgets,
	layoutEntries,
	layoutToStore,
	moveWidget,
	needsRoutine,
	parseEntry,
	partsParam,
	removeWidget,
	reorderWidget,
	resolveLayout,
	serializeLayout,
	setWidgetWidth,
	toggleWidgetWidth,
	unionNeeds,
	validateWidgetDefs
} from '$lib/components/pulse/layout';
import { WIDGET_DEFS, WIDGETS } from '$lib/components/pulse/registry';
import type { PulseWidgetDef } from '$lib/components/pulse/types';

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
	it('the default layout is the Device tab as it was: order and widths', () => {
		expect(resolveLayout(null, WIDGET_DEFS).map((w) => [w.def.id, w.full])).toEqual([
			['pulse-hero', true],
			['vehicle', true],
			['km-per-day', true],
			['day-trips', false],
			['range-totals', false],
			['records', false],
			['time-at-speed', false],
			['explored', false],
			['routine-score', false],
			['routine-blocks', false],
			['trips-vs-usual', false],
			['trip-ends', false],
			['usual-places', false]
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
			'trip-ends',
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
