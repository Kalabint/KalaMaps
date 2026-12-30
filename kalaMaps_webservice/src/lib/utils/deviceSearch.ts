/**
 * The device search of the map's device list and of the settings' device lists: one rule,
 * so a device found in one place is found in the other.
 */

/** What the search reads of a device. */
export interface SearchableDevice {
	name?: string | null;
	/** The tracker's identifier in Traccar (IMEI and the like). */
	uniqueId?: string | null;
}

/** The devices whose name or identifier contains `query`, in any case. A blank query keeps all. */
export function searchDevices<T extends SearchableDevice>(devices: T[], query: string): T[] {
	const q = query.trim().toLowerCase();
	if (!q) return devices;
	return devices.filter(
		(d) => (d.name ?? '').toLowerCase().includes(q) || (d.uniqueId ?? '').toLowerCase().includes(q)
	);
}
