import { describe, it, expect } from 'vitest';
import {
	addWidget,
	hiddenWidgets,
	layoutIds,
	layoutToStore,
	moveWidget,
	needsRoutine,
	partsParam,
	removeWidget,
	resolveLayout,
	unionNeeds,
	validateWidgetDefs
} from '$lib/components/pulse/layout';
import { WIDGET_DEFS, WIDGETS } from '$lib/components/pulse/registry';
import type { PulseWidgetDef } from '$lib/components/pulse/types';

const def = (o: Partial<PulseWidgetDef> & { id: string }): PulseWidgetDef => ({
	title: o.id,
	description: 'd',
	area: 'main',
	needs: [],
	defaultOn: true,
	order: 10,
	...o
});

const A = def({ id: 'a', area: 'main', order: 20 });
const B = def({ id: 'b', area: 'main', order: 10 });
const C = def({ id: 'c', area: 'side', order: 10, needs: ['routine'] });
const D = def({ id: 'd', area: 'side', order: 5, defaultOn: false, needs: ['speedBands'] });
const E = def({ id: 'e', area: 'side', order: 20, needs: ['detail', 'cellDiscovery'] });
const DEFS = [A, B, C, D, E];
const idsOf = (l: PulseWidgetDef[]) => l.map((d) => d.id);

describe('validateWidgetDefs', () => {
	it('accepts a valid set', () => {
		expect(() => validateWidgetDefs(DEFS)).not.toThrow();
	});
	it('rejects a duplicate id', () => {
		expect(() => validateWidgetDefs([A, def({ id: 'a' })])).toThrow(/twice/);
	});
	it('rejects an id that is not kebab-case', () => {
		for (const id of ['Records', 'a_b', '1a', '', 'a'.repeat(41)])
			expect(() => validateWidgetDefs([def({ id })])).toThrow(/kebab/);
	});
	it('rejects an unknown area and an unknown need', () => {
		expect(() => validateWidgetDefs([def({ id: 'x', area: 'left' as never })])).toThrow(/area/);
		expect(() => validateWidgetDefs([def({ id: 'x', needs: ['cells' as never] })])).toThrow(
			/need/
		);
	});
	it('rejects a wide side widget and a missing description', () => {
		expect(() => validateWidgetDefs([def({ id: 'x', area: 'side', wide: true })])).toThrow(/wide/);
		expect(() => validateWidgetDefs([def({ id: 'x', description: '' })])).toThrow(/description/);
	});
});

describe('the widget files', () => {
	it('the registry holds one validated definition and component per file', () => {
		expect(WIDGETS.length).toBe(13);
		expect(() => validateWidgetDefs(WIDGET_DEFS)).not.toThrow();
		expect(WIDGETS.every((w) => typeof w.component === 'function')).toBe(true);
	});
	it('the default layout is the Device tab as it was: order, areas and widths', () => {
		expect(resolveLayout(null, WIDGET_DEFS).map((d) => [d.id, d.area, !!d.wide])).toEqual([
			['pulse-hero', 'main', true],
			['vehicle', 'main', true],
			['km-per-day', 'main', true],
			['day-trips', 'main', false],
			['range-totals', 'side', false],
			['records', 'side', false],
			['time-at-speed', 'side', false],
			['explored', 'side', false],
			['routine-score', 'side', false],
			['routine-blocks', 'side', false],
			['trips-vs-usual', 'side', false],
			['trip-ends', 'side', false],
			['usual-places', 'side', false]
		]);
	});
});

describe('resolveLayout', () => {
	it('null gives the defaultOn widgets by area, then order', () => {
		expect(idsOf(resolveLayout(null, DEFS))).toEqual(['b', 'a', 'c', 'e']);
	});
	it('a saved list keeps its order, areas included', () => {
		expect(idsOf(resolveLayout(['e', 'a', 'c', 'd'], DEFS))).toEqual(['e', 'a', 'c', 'd']);
	});
	it('drops unknown and duplicate ids', () => {
		expect(idsOf(resolveLayout(['a', 'zz', 'a', 'c', 'c'], DEFS))).toEqual(['a', 'c']);
	});
	it('an empty list shows nothing; null does not', () => {
		expect(resolveLayout([], DEFS)).toEqual([]);
		expect(resolveLayout(null, DEFS)).not.toEqual([]);
	});
	it('a widget added later is hidden for a saved layout, shown by default when defaultOn', () => {
		const added = def({ id: 'new', area: 'side', order: 99 });
		expect(idsOf(resolveLayout(['a'], [...DEFS, added]))).toEqual(['a']);
		expect(idsOf(hiddenWidgets(resolveLayout(['a'], [...DEFS, added]), [...DEFS, added]))).toContain(
			'new'
		);
		expect(idsOf(resolveLayout(null, [...DEFS, added]))).toContain('new');
	});
});

describe('layout edits', () => {
	it('lists the hidden widgets in default order', () => {
		expect(idsOf(hiddenWidgets(resolveLayout(['a', 'c'], DEFS), DEFS))).toEqual(['b', 'd', 'e']);
	});
	it('removes and adds on the materialised default', () => {
		expect(removeWidget(null, DEFS, 'a')).toEqual(['b', 'c', 'e']);
		expect(addWidget(null, DEFS, 'd')).toEqual(['b', 'a', 'c', 'e', 'd']);
		expect(addWidget(['a'], DEFS, 'a')).toEqual(['a']);
		expect(addWidget(['a'], DEFS, 'nope')).toEqual(['a']);
	});
	it('moves within the area only', () => {
		expect(moveWidget(null, DEFS, 'a', -1)).toEqual(['a', 'b', 'c', 'e']);
		expect(moveWidget(null, DEFS, 'b', -1)).toEqual(['b', 'a', 'c', 'e']);
		expect(moveWidget(null, DEFS, 'a', 1)).toEqual(['b', 'a', 'c', 'e']);
		expect(moveWidget(null, DEFS, 'c', 1)).toEqual(['b', 'a', 'e', 'c']);
		expect(moveWidget(['a', 'c', 'b'], DEFS, 'b', -1)).toEqual(['b', 'c', 'a']);
	});
	it('materialises the default list', () => {
		expect(layoutIds(null, DEFS)).toEqual(['b', 'a', 'c', 'e']);
	});
});

describe('needs and query gating', () => {
	it('unions the needs of the shown widgets', () => {
		expect([...unionNeeds([A, C, E])].sort()).toEqual(['cellDiscovery', 'detail', 'routine']);
		expect(unionNeeds([]).size).toBe(0);
	});
	it('asks for the optional parts only', () => {
		expect(partsParam(unionNeeds([A, C]))).toBe('');
		expect(partsParam(unionNeeds([D]))).toBe('speedBands');
		expect(partsParam(unionNeeds([D, E]))).toBe('speedBands,cellDiscovery');
	});
	it('requests the routine only while a shown widget needs it', () => {
		expect(needsRoutine(unionNeeds(resolveLayout(['a', 'c'], DEFS)))).toBe(true);
		expect(needsRoutine(unionNeeds(resolveLayout(['a', 'e'], DEFS)))).toBe(false);
		expect(needsRoutine(unionNeeds(resolveLayout([], DEFS)))).toBe(false);
	});
	it('on the real widgets: the hero reads new cells, the routine cards the routine', () => {
		const all = resolveLayout(null, WIDGET_DEFS);
		const without = (...ids: string[]) => all.filter((d) => !ids.includes(d.id));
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
		// Explored alone is not enough to drop the part: the hero's new-cells tile needs it.
		expect(partsParam(unionNeeds(without('time-at-speed', 'explored')))).toBe('cellDiscovery');
		expect(partsParam(unionNeeds(without('time-at-speed', 'explored', 'pulse-hero')))).toBe('');
	});
});

describe('layoutToStore', () => {
	it('stores null for the default layout, so later defaultOn widgets flow in', () => {
		expect(layoutToStore(null, DEFS)).toBeNull();
		expect(layoutToStore(['b', 'a', 'c', 'e'], DEFS)).toBeNull();
		expect(layoutToStore(moveWidget(null, DEFS, 'b', -1), DEFS)).toBeNull(); // a no-op move
	});
	it('stores the list once it differs, empty included', () => {
		expect(layoutToStore(['a', 'b', 'c', 'e'], DEFS)).toEqual(['a', 'b', 'c', 'e']);
		expect(layoutToStore(removeWidget(null, DEFS, 'a'), DEFS)).toEqual(['b', 'c', 'e']);
		expect(layoutToStore([], DEFS)).toEqual([]);
	});
});
