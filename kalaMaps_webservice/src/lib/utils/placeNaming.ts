/**
 * What a found place is offered as, for the surfaces that list them (the places
 * page and Pulse's places map): the word Home or Work, then the tiles' names.
 * Asked per place and kept while the surface lives (docs/design/places.md).
 */
import { SvelteMap } from 'svelte/reactivity';
import { sleptAt, type FoundPlace, type OfferedWord } from '$lib/shared/foundPlaces';
import type { SheetOpen } from '$lib/stores/places';
import type { Suggestion } from './placeSuggest';

export function placeNaming(words: () => ReadonlyMap<string, OfferedWord>) {
	/** By place key; an empty list: the tiles gave nothing. */
	const tileNames = new SvelteMap<string, Suggestion[]>();
	/** The alternative tapped, by place key. */
	const chosen = new SvelteMap<string, string>();
	const asked = new Map<string, Promise<void>>();
	// The tile reader is heavy: loaded with the first question, not with the page.
	let orderNames: typeof import('./placeSuggest').orderNames | undefined;

	function ask(p: FoundPlace): Promise<void> {
		if (p.place) return Promise.resolve();
		let answer = asked.get(p.key);
		if (!answer) {
			answer = import('./placeSuggest')
				.then((m) => {
					orderNames = m.orderNames;
					return m.suggestNames(p);
				})
				.catch(() => [])
				.then((names) => {
					tileNames.set(p.key, names);
					// No answer: a later look at the place asks again.
					if (!names.length) asked.delete(p.key);
				});
			asked.set(p.key, answer);
		}
		return answer;
	}

	function optionsOf(p: FoundPlace): Suggestion[] {
		const word = words().get(p.key);
		const held = tileNames.get(p.key);
		const names = held && orderNames ? orderNames(held, sleptAt(p.stays)) : [];
		return word ? [word, ...names.slice(0, 3)] : names;
	}

	const suggestion = (p: FoundPlace): Suggestion | undefined => {
		const options = optionsOf(p);
		return options.find((o) => o.name === chosen.get(p.key)) ?? options[0];
	};

	/** What the naming sheet opens with: the place, or the suggestion filled in. */
	function sheetFor(p: FoundPlace): SheetOpen {
		if (p.place) return { lat: p.lat, lon: p.lon, place: p.place };
		const s = suggestion(p);
		return { lat: p.lat, lon: p.lon, draft: { name: s?.name, icon: s?.icon, radiusM: p.radiusM } };
	}

	return { tileNames, chosen, ask, optionsOf, suggestion, sheetFor };
}
