import { WIDGET_NEEDS, type PulseShownWidget, type PulseWidgetDef, type WidgetNeed } from './types';
import { PULSE_WIDGET_ENTRY, PULSE_WIDGET_ID } from '$lib/userPrefs';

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
		if (!d.title || !d.description)
			throw new Error(`Pulse widget "${d.id}": title and description are required`);
		if (!Array.isArray(d.needs)) throw new Error(`Pulse widget "${d.id}": needs must be an array`);
		for (const n of d.needs)
			if (!(WIDGET_NEEDS as readonly string[]).includes(n))
				throw new Error(`Pulse widget "${d.id}": unknown need "${String(n)}"`);
		if (typeof d.defaultOn !== 'boolean' || !Number.isFinite(d.order))
			throw new Error(`Pulse widget "${d.id}": defaultOn must be boolean and order a number`);
	}
}

const byOrder = (a: PulseWidgetDef, b: PulseWidgetDef) =>
	a.order - b.order || a.id.localeCompare(b.id);

/** One saved entry -> id and explicit width (null = the definition's default). */
export function parseEntry(entry: string): { id: string; width: 'full' | 'col' | null } | null {
	const m = PULSE_WIDGET_ENTRY.exec(entry);
	return m ? { id: m[1], width: (m[2] as 'full' | 'col' | undefined) ?? null } : null;
}

/**
 * The widgets to show, in order, each with its width. null is the default layout: the
 * defaultOn widgets by `order`, at their default width. A saved list keeps its own order;
 * ids no definition has, malformed entries and repeats are dropped, so a layout outlives a
 * removed widget file. An `id` entry takes the definition's default width.
 */
export function resolveLayout(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): PulseShownWidget[] {
	if (entries === null)
		return defs
			.filter((d) => d.defaultOn)
			.sort(byOrder)
			.map((def) => ({ def, full: !!def.wide }));
	const byId = new Map(defs.map((d) => [d.id, d]));
	const out: PulseShownWidget[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const p = typeof entry === 'string' ? parseEntry(entry) : null;
		const def = p && byId.get(p.id);
		if (!p || !def || seen.has(p.id)) continue;
		seen.add(p.id);
		out.push({ def, full: p.width === null ? !!def.wide : p.width === 'full' });
	}
	return out;
}

/** The canonical entry list: a suffix only where the width differs from the default. */
export function serializeLayout(layout: readonly PulseShownWidget[]): string[] {
	return layout.map(({ def, full }) =>
		full === !!def.wide ? def.id : `${def.id}:${full ? 'full' : 'col'}`
	);
}

/** The definitions a layout does not show, in default order. */
export function hiddenWidgets(
	shown: readonly PulseShownWidget[],
	defs: readonly PulseWidgetDef[]
): PulseWidgetDef[] {
	const on = new Set(shown.map((w) => w.def.id));
	return defs.filter((d) => !on.has(d.id)).sort(byOrder);
}

/** Edits work on an explicit entry list; null (default) is materialised first. */
export function layoutEntries(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): string[] {
	return serializeLayout(resolveLayout(entries, defs));
}

/**
 * What to store for an edited list: null when it is the default layout, widths
 * included, so later defaultOn widgets still flow in.
 */
export function layoutToStore(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[]
): string[] | null {
	const cur = layoutEntries(entries, defs);
	const def = layoutEntries(null, defs);
	return cur.length === def.length && cur.every((e, i) => e === def[i]) ? null : cur;
}

function edit(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	fn: (list: PulseShownWidget[]) => PulseShownWidget[]
): string[] {
	return serializeLayout(fn(resolveLayout(entries, defs)));
}

export const removeWidget = (
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string
): string[] => edit(entries, defs, (l) => l.filter((w) => w.def.id !== id));

/** Appends at the end, at the definition's default width. */
export const addWidget = (
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string
): string[] =>
	edit(entries, defs, (l) => {
		const def = defs.find((d) => d.id === id);
		return !def || l.some((w) => w.def.id === id) ? l : [...l, { def, full: !!def.wide }];
	});

/** Moves the widget one place in list order; a no-op at either end. */
export function moveWidget(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string,
	dir: -1 | 1
): string[] {
	return edit(entries, defs, (l) => {
		const at = l.findIndex((w) => w.def.id === id);
		const to = at + dir;
		if (at < 0 || to < 0 || to >= l.length) return l;
		const next = [...l];
		[next[at], next[to]] = [next[to], next[at]];
		return next;
	});
}

/**
 * Drop: moves the widget so it lands at `index` of the list without it (0 = first,
 * length = last). The index a drop target gives is "before / after that card".
 */
export function reorderWidget(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string,
	index: number
): string[] {
	return edit(entries, defs, (l) => {
		const item = l.find((w) => w.def.id === id);
		if (!item) return l;
		const rest = l.filter((w) => w !== item);
		const at = Math.max(0, Math.min(rest.length, Math.trunc(index)));
		return [...rest.slice(0, at), item, ...rest.slice(at)];
	});
}

export const setWidgetWidth = (
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string,
	full: boolean
): string[] => edit(entries, defs, (l) => l.map((w) => (w.def.id === id ? { ...w, full } : w)));

export const toggleWidgetWidth = (
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	id: string
): string[] =>
	edit(entries, defs, (l) => l.map((w) => (w.def.id === id ? { ...w, full: !w.full } : w)));

/** The distinct needs of the shown widgets. */
export function unionNeeds(shown: readonly PulseShownWidget[]): Set<WidgetNeed> {
	return new Set(shown.flatMap((w) => w.def.needs));
}

/** The `parts` param value for /api/pulse: the optional parts a layout needs, possibly empty. */
export function partsParam(needs: ReadonlySet<WidgetNeed>): string {
	return PULSE_PARTS.filter((p) => needs.has(p)).join(',');
}

export const needsRoutine = (needs: ReadonlySet<WidgetNeed>): boolean => needs.has('routine');

// ── Columns ────────────────────────────────────────────────────────────────

/** The narrowest a column may get, and the gap between columns (px). */
export const MIN_COLUMN_PX = 380;
export const COLUMN_GAP_PX = 14;

/** How many columns fit a container: as many as keep each at least MIN_COLUMN_PX, at least one. */
export function columnCount(widthPx: number, min = MIN_COLUMN_PX, gap = COLUMN_GAP_PX): number {
	return widthPx > 0 ? Math.max(1, Math.floor((widthPx + gap) / (min + gap))) : 1;
}

/**
 * Splits weights into min(k, n) contiguous non-empty runs so that the heaviest run is as
 * light as possible (linear partition). Returns the runs as index lists; the order is kept.
 */
export function partitionRuns(weights: readonly number[], k: number): number[][] {
	const n = weights.length;
	if (n === 0) return [];
	const m = Math.max(1, Math.min(Math.trunc(k) || 1, n));
	const pre = [0];
	for (const w of weights) pre.push(pre[pre.length - 1] + w);
	const cost = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(Infinity));
	const cut = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	cost[0][0] = 0;
	for (let j = 1; j <= m; j++)
		for (let i = j; i <= n; i++)
			for (let t = j - 1; t < i; t++) {
				const c = Math.max(cost[j - 1][t], pre[i] - pre[t]);
				if (c < cost[j][i]) {
					cost[j][i] = c;
					cut[j][i] = t;
				}
			}
	const runs: number[][] = [];
	for (let j = m, i = n; j >= 1; j--) {
		const t = cut[j][i];
		runs.unshift(Array.from({ length: i - t }, (_, x) => t + x));
		i = t;
	}
	return runs;
}

export type PlanBlock =
	| { key: string; kind: 'full'; item: PulseShownWidget }
	| { key: string; kind: 'cols'; columns: PulseShownWidget[][] };

/**
 * The explicit layout: the list in order, cut into blocks at each full-width widget, and
 * each run of column-width widgets split into k contiguous columns from the measured
 * heights (an unmeasured widget weighs `fallback`, an empty one nothing). Order is kept:
 * down column 1, then column 2.
 */
export function buildPlan(
	shown: readonly PulseShownWidget[],
	heights: Readonly<Record<string, number>>,
	k: number,
	gap = COLUMN_GAP_PX,
	fallback = 200
): PlanBlock[] {
	const plan: PlanBlock[] = [];
	let run: PulseShownWidget[] = [];
	// A column block is keyed by its ordinal among the column blocks, a full-width block by its
	// widget (the prefixes cannot collide). A reorder inside a block, or removing a full-width
	// card above the only column block, keeps the key. An edit that adds or removes a column block
	// ahead renumbers the later blocks and remounts their cards.
	let ordinal = 0;
	const flush = () => {
		if (!run.length) return;
		const weights = run.map((w) => {
			const h = heights[w.def.id] ?? fallback;
			return h > 0 ? h + gap : 0;
		});
		const columns = partitionRuns(weights, k).map((idx) => idx.map((i) => run[i]));
		// Always k equal columns: a short run leaves the trailing ones empty, so a lone
		// column-width card is one column wide, not the whole row.
		while (columns.length < Math.max(1, Math.trunc(k))) columns.push([]);
		plan.push({ key: `c:${ordinal++}`, kind: 'cols', columns });
		run = [];
	};
	for (const w of shown) {
		if (w.full) {
			flush();
			plan.push({ key: `f:${w.def.id}`, kind: 'full', item: w });
		} else run.push(w);
	}
	flush();
	return plan;
}

// ── When the column split is recomputed ───────────────────────────────────

export interface MeasureState {
	/** layout, edit mode, column count, device and range, joined. */
	key: string;
	/** The device's data has landed (detail, and the routine if a shown widget needs it). */
	settled: boolean;
}

export function measureState(
	shown: readonly PulseShownWidget[],
	editing: boolean,
	k: number,
	device: string | null,
	range: number,
	settled: boolean
): MeasureState {
	const layout = shown.map((w) => w.def.id + (w.full ? '!' : '')).join(',');
	return { key: [layout, editing, k, device, range].join('|'), settled };
}

/**
 * Heights are measured once the device's data has settled, and only then: when it has just
 * settled, or when the layout, device, range or column count changed while settled. Never
 * from cards that are still empty, and not on a day pick, a hover, a live fix or other later
 * height changes: the split must not move under the reader. While the data is unsettled the
 * previous split stays.
 */
export function remeasureNeeded(prev: MeasureState | null, next: MeasureState): boolean {
	return next.settled && (!prev || !prev.settled || prev.key !== next.key);
}

/** The list with one widget moved so it lands at `index` of the list without it. */
export function moveShown(
	shown: readonly PulseShownWidget[],
	id: string,
	index: number
): PulseShownWidget[] {
	const item = shown.find((w) => w.def.id === id);
	if (!item) return [...shown];
	const rest = shown.filter((w) => w !== item);
	const at = Math.max(0, Math.min(rest.length, Math.trunc(index)));
	return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/**
 * The index a drop on `target` (before it, or after it) gives in the list without the dragged
 * widget, or null when the drop would change nothing (the widget's own slot, or the index it
 * already has). The insert line is drawn from this same answer.
 */
export function dropIndexFor(
	ids: readonly string[],
	id: string,
	target: { id: string; after: boolean }
): number | null {
	if (target.id === id) return null;
	const at = ids.filter((x) => x !== id).indexOf(target.id);
	const index = at + (target.after ? 1 : 0);
	return at < 0 || index === ids.indexOf(id) ? null : index;
}

/**
 * A measurement that came due while the container was gone is made when it is back, but only
 * once the data has settled; otherwise it stays pending and the settle measures.
 */
export const shouldMeasureOnMount = (
	skipped: boolean,
	mounted: boolean,
	settled: boolean
): boolean => skipped && mounted && settled;

/**
 * Whether a just-dropped card needs scrolling to, and how: only when its top is not in view
 * (above the visible scroll area, or within 48 px of its bottom edge, too low to show the
 * title and edit pill). A card taller than the visible area aligns its top to the start, so its
 * title stays visible; any other card scrolls the least needed. Null when the top is in view.
 */
export function revealScroll(
	card: { top: number; height: number },
	box: { top: number; bottom: number },
	viewportHeight: number
): 'start' | 'nearest' | null {
	const top = Math.max(box.top, 0);
	const bottom = Math.min(box.bottom, viewportHeight);
	if (card.top >= top && card.top <= bottom - 48) return null;
	return card.height > bottom - top ? 'start' : 'nearest';
}
