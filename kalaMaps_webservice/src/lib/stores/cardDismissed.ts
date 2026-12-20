import { writable, type Readable } from 'svelte/store';
import { followDevice } from './shared';

/**
 * Whether the device card is open, kept outside the component so it survives
 * /map being mounted again. The card opens only through show(), called by the
 * two user selections (a live marker, a device row) right after they set the
 * follow. Any change of the follow, whoever makes it (a click, a page's own
 * pick like /statistics/live), closes it first, so a follow set by code never
 * shows the card. The subscription to the follow lives here (module level),
 * not in the card, so a component subscribing again compares nothing.
 * In memory only: a reload forgets.
 */
export function createCardOpen(follow: Readable<string | null>) {
	const { subscribe, set } = writable(false);
	let prev: string | null | undefined;
	follow.subscribe((v) => {
		if (prev !== undefined && v !== prev) set(false);
		prev = v;
	});
	return { subscribe, show: () => set(true), close: () => set(false) };
}

export const cardOpen = createCardOpen(followDevice);
