/**
 * Bringing the followed device's row into view in the device list. The follow
 * is a bare Traccar id of the live server and ids collide across servers, so
 * the row is found the way DevicePanel highlights it: by that server's key.
 */
import { deviceRefKey } from '$lib/deviceRef';

/** Rows carry this as `data-key` (deviceRefKey). */
export const ROW_KEY_ATTR = 'data-key';

/**
 * deviceRefKey of the listed device the follow names, or null. With the live
 * server not yet known (null) the first device of that id matches, as the
 * row highlight does.
 */
export function followedRowKey(
	devices: readonly { serverId: string; deviceId?: number; id?: number }[],
	followed: number | null,
	liveServerId: string | null
): string | null {
	if (followed === null) return null;
	for (const d of devices) {
		const id = d.deviceId ?? d.id;
		if (id !== followed) continue;
		if (liveServerId === null || liveServerId === d.serverId)
			return deviceRefKey({ serverId: d.serverId, deviceId: id });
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
