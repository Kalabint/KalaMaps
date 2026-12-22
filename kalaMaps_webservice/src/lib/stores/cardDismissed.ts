import { get, writable, type Readable } from 'svelte/store';
import { followDevice } from './shared';

/**
 * Whether the device card is open, kept outside the component: the layout closes
 * it on every change of page (a change of the query alone is the same page), and
 * the follow stays. The card opens only through show(), called by the
 * two user selections (a live marker, a device row) right after they set the
 * follow; a click on the followed device whose card is closed shows it again
 * (see clickAction). Any change of the follow, whoever makes it (a click, a page's own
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

/**
 * What a click on a device does. Only a click on the followed device with its
 * card open clears the follow; with the card closed (a follow set by code, or
 * closed with the x) it shows the card and keeps the follow.
 */
export function clickAction(
	followed: string | null,
	key: string,
	open: boolean
): 'follow' | 'show' | 'unfollow' {
	if (followed !== key) return 'follow';
	return open ? 'unfollow' : 'show';
}

/** Applies clickAction to the live stores; shared by the marker and the list row. */
export function selectDevice(key: string) {
	const action = clickAction(get(followDevice), key, get(cardOpen));
	if (action === 'unfollow') followDevice.set(null);
	else {
		if (action === 'follow') followDevice.set(key);
		cardOpen.show();
	}
}
