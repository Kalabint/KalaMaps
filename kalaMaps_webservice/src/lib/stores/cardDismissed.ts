import { writable, type Readable } from 'svelte/store';
import { followDevice } from './shared';

/**
 * Whether the user closed the device card, kept outside the component so it
 * survives /map being mounted again. The subscription to the follow lives here
 * (module level), not in the card, so only a real change of the follow resets
 * it; a component subscribing again compares nothing. In memory only.
 */
export function createCardDismissal(follow: Readable<string | null>) {
	const { subscribe, set } = writable(false);
	let prev: string | null | undefined;
	follow.subscribe((v) => {
		if (prev !== undefined && v !== prev) set(false);
		prev = v;
	});
	return { subscribe, close: () => set(true) };
}

export const cardDismissed = createCardDismissal(followDevice);
