import {
	WIDGET_AREAS,
	WIDGET_NEEDS,
	type PulseWidgetDef,
	type WidgetArea,
	type WidgetNeed
} from './types';
import { PULSE_WIDGET_ID } from '$lib/userPrefs';

/** The optional parts of /api/pulse, as its `parts` param names them. */
export const PULSE_PARTS = ['speedBands', 'cellDiscovery'] as const;
export type PulsePart = (typeof PULSE_PARTS)[number];

/**
 * Throws on the first problem. registry.ts runs it on import, so a bad definition fails
 * /statistics at request time (the build never evaluates it); the guard is the unit test
 * that imports the registry.
 */
export function validateWidgetDefs(defs: readonly PulseWidgetDef[]): void {
	const seen = new Set<string>();
	for (const d of defs) {
		if (typeof d.id !== 'string' || !PULSE_WIDGET_ID.test(d.id))
			throw new Error(`Pulse widget id "${String(d.id)}" is not kebab-case`);
		if (seen.has(d.id)) throw new Error(`Pulse widget id "${d.id}" is used twice`);
		seen.add(d.id);
		if (!(WIDGET_AREAS as readonly string[]).includes(d.area))
			throw new Error(`Pulse widget "${d.id}": unknown area "${String(d.area)}"`);
		if (!d.title || !d.description)
			throw new Error(`Pulse widget "${d.id}": title and description are required`);
		if (!Array.isArray(d.needs)) throw new Error(`Pulse widget "${d.id}": needs must be an array`);
		for (const n of d.needs)
			if (!(WIDGET_NEEDS as readonly string[]).includes(n))
				throw new Error(`Pulse widget "${d.id}": unknown need "${String(n)}"`);
		if (typeof d.defaultOn !== 'boolean' || !Number.isFinite(d.order))
			throw new Error(`Pulse widget "${d.id}": defaultOn must be boolean and order a number`);
		if (d.wide && d.area !== 'main')
			throw new Error(`Pulse widget "${d.id}": only main-area widgets can be wide`);
	}
}

const areaRank = (a: WidgetArea) => WIDGET_AREAS.indexOf(a);

/**
 * The widgets to show, in order. null is the default layout: the defaultOn widgets
 * by area, then `order`. A saved list keeps its own order; ids no definition has
 * and repeats are dropped, so a layout outlives a removed widget file.
 */
export function resolveLayout(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): PulseWidgetDef[] {
	if (ids === null)
		return defs
			.filter((d) => d.defaultOn)
			.sort(
				(a, b) =>
					areaRank(a.area) - areaRank(b.area) || a.order - b.order || a.id.localeCompare(b.id)
			);
	const byId = new Map(defs.map((d) => [d.id, d]));
	const out: PulseWidgetDef[] = [];
	const seen = new Set<string>();
	for (const id of ids) {
		const d = byId.get(id);
		if (!d || seen.has(id)) continue;
		seen.add(id);
		out.push(d);
	}
	return out;
}

/** The definitions a layout does not show, in default order. */
export function hiddenWidgets(
	shown: readonly PulseWidgetDef[],
	defs: readonly PulseWidgetDef[]
): PulseWidgetDef[] {
	const on = new Set(shown.map((d) => d.id));
	return resolveLayout(
		defs.map((d) => d.id),
		defs
	)
		.filter((d) => !on.has(d.id))
		.sort(
			(a, b) => areaRank(a.area) - areaRank(b.area) || a.order - b.order || a.id.localeCompare(b.id)
		);
}

/** What to store for an edited list: null when it is the default layout, so later defaultOn widgets still flow in. */
export function layoutToStore(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): string[] | null {
	const cur = layoutIds(ids, defs);
	const def = layoutIds(null, defs);
	return cur.length === def.length && cur.every((id, i) => id === def[i]) ? null : cur;
}

/** Layout edits work on an explicit id list; null (default) is materialised first. */
export function layoutIds(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): string[] {
	return resolveLayout(ids, defs).map((d) => d.id);
}

export function removeWidget(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string
): string[] {
	return layoutIds(ids, defs).filter((x) => x !== id);
}

/** Appends to the end of the widget's area (the end of the list). */
export function addWidget(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string
): string[] {
	const cur = layoutIds(ids, defs);
	return cur.includes(id) || !defs.some((d) => d.id === id) ? cur : [...cur, id];
}

/** Swaps the widget with its neighbour in the same area; no-op at the end of the area. */
export function moveWidget(
	ids: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string,
	dir: -1 | 1
): string[] {
	const cur = layoutIds(ids, defs);
	const area = new Map(defs.map((d) => [d.id, d.area]));
	const at = cur.indexOf(id);
	if (at < 0) return cur;
	for (let i = at + dir; i >= 0 && i < cur.length; i += dir) {
		if (area.get(cur[i]) !== area.get(id)) continue;
		const next = [...cur];
		[next[at], next[i]] = [next[i], next[at]];
		return next;
	}
	return cur;
}

/** The distinct needs of the shown widgets. */
export function unionNeeds(shown: readonly PulseWidgetDef[]): Set<WidgetNeed> {
	return new Set(shown.flatMap((d) => d.needs));
}

/** The `parts` param value for /api/pulse: the optional parts a layout needs, possibly empty. */
export function partsParam(needs: ReadonlySet<WidgetNeed>): string {
	return PULSE_PARTS.filter((p) => needs.has(p)).join(',');
}

export const needsRoutine = (needs: ReadonlySet<WidgetNeed>): boolean => needs.has('routine');
