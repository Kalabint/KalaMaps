/**
 * The map's colour scales as data. Anything that colours the map hands over a
 * spec and gets a handle back; MapLegendStack is the only thing that draws
 * them, so a layer never owns legend markup, and a scale goes when its owner
 * lets go (MapWorkspace does it for a tool as its row is ticked and unticked).
 */
import { writable } from 'svelte/store';

export type LegendSpec = {
	/** Unique: a second add with the same id replaces the first. */
	id: string;
	title: string;
	/** A Material icon name. */
	icon?: string;
	/** What the colour measures, with its unit. */
	measure: string;
	/** A CSS gradient, low to high. */
	gradient: string;
	minLabel: string;
	maxLabel: string;
	/** One short line under the scale, on the map. */
	note?: string;
	/** Shown as the tooltip. */
	hint?: string;
	/** Stack position, lowest first; ties keep the order they were added in. */
	order?: number;
};

export type LegendHandle = {
	/** Replaces the spec (same id): a scale whose title, gradient or labels change. */
	update: (spec: LegendSpec) => void;
	remove: () => void;
};

const store = writable<LegendSpec[]>([]);
export const legends = { subscribe: store.subscribe };

/** Puts a scale on the map; call `remove()` to take it off again. */
export function addLegend(spec: LegendSpec): LegendHandle {
	let id = spec.id;
	const put = (s: LegendSpec) =>
		store.update((l) => {
			const i = l.findIndex((x) => x.id === id);
			const next = i < 0 ? [...l, s] : l.map((x, j) => (j === i ? s : x));
			return next.every((x) => x.order !== undefined)
				? [...next].sort((a, b) => a.order! - b.order!)
				: next;
		});
	put(spec);
	return {
		update: (s) => {
			id = s.id;
			put(s);
		},
		remove: () => store.update((l) => l.filter((x) => x.id !== id))
	};
}
