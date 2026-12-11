/**
 * Bringing the followed device's row into view in the device list. The follow
 * is a deviceRefKey (ids collide across servers), the same key the rows carry.
 */
import { deviceRefKey } from '$lib/deviceRef';

/** Rows carry this as `data-key` (deviceRefKey). */
export const ROW_KEY_ATTR = 'data-key';

/** The followed deviceRefKey when the list holds that device, else null. */
export function followedRowKey(
	devices: readonly { serverId: string; deviceId?: number; id?: number }[],
	followed: string | null
): string | null {
	if (followed === null) return null;
	for (const d of devices) {
		const id = d.deviceId ?? d.id;
		if (id === undefined) continue;
		const key = deviceRefKey({ serverId: d.serverId, deviceId: id });
		if (key === followed) return key;
	}
	return null;
}

/**
 * Scrolls the row with `key` just into view, at once; false when the list has no
 * such row. Instant on purpose: a smooth scroll was dropped by the browser in
 * every measured run (the map is redrawing as the follow starts), leaving the row
 * below the fold.
 */
export function scrollRowIntoView(
	list: ParentNode | null | undefined,
	key: string | null
): boolean {
	if (!list || key === null) return false;
	const row = [...list.querySelectorAll<HTMLElement>(`[${ROW_KEY_ATTR}]`)].find(
		(e) => e.getAttribute(ROW_KEY_ATTR) === key
	);
	if (!row) return false;
	row.scrollIntoView({ block: 'nearest', behavior: 'auto' });
	return true;
}
