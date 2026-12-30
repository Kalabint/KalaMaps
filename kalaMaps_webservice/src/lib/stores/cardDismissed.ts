import { get, writable, type Readable } from 'svelte/store';
import { followDevice } from './shared';

/**
 * Whether the device card is open, kept outside the component: the layout closes
 * it on every change of page (a change of the query alone is the same page), and
 * the follow stays. The card opens only through show(), called by the
 * two user selections (a live marker, a device row) right after they set the
 * follow; a click on the followed device whose card is closed shows it again
 * (see clickAction). Any change of the follow, whoever makes it (a click, a page's own
 * pick like /insights/live-delta), closes it first, so a follow set by code never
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

/** The open card's element: what else floats over the map keeps clear of it. */
export const cardNode = writable<HTMLElement | null>(null);

/** The map's speed strip while it is up: the card keeps a band free below it. */
export const stripNode = writable<HTMLElement | null>(null);

/** /map is where the card belongs; elsewhere it would cover the page's own map. */
export const isMapPath = (pathname: string) => pathname === '/map' || pathname.startsWith('/map/');

/**
 * What a click on a device does. Only a click on the followed device with its
 * card open clears the follow; with the card closed (a follow set by code, or
 * closed with the x) it shows the card and keeps the follow. A click on another
 * device follows it and, on /map only, shows its card too, unless the card of
 * the followed one is closed: a hidden card stays hidden.
 */
export function clickAction(
	followed: string | null,
	key: string,
	open: boolean,
	onMap = true
): 'follow' | 'followOnly' | 'show' | 'unfollow' {
	const hidden = followed !== null && !open;
	if (followed !== key) return onMap && !hidden ? 'follow' : 'followOnly';
	return open ? 'unfollow' : 'show';
}

/**
 * Applies clickAction to the live stores; shared by the marker and the list row.
 * The pathname comes from the call site, so this module needs no `$app` store.
 */
export function selectDevice(key: string, pathname: string) {
	const action = clickAction(get(followDevice), key, get(cardOpen), isMapPath(pathname));
	if (action === 'unfollow') followDevice.set(null);
	else if (action === 'followOnly') followDevice.set(key);
	else {
		if (action === 'follow') followDevice.set(key);
		cardOpen.show();
	}
}
