/**
 * The pure rules of the Settings → Stored data "Deleted devices" list: what state a
 * deleted-device marker is in, when Undo may be used, and what to call the device
 * (its name left with its km_devices row, so the identifier is what is left).
 */

/** What a deleted-device marker carries for these rules (the server's DeletedDeviceMarker satisfies it). */
export interface DeletedMarkerLike {
	serverId: string;
	deviceId: number;
	uniqueId: string | null;
	deletedAt: string;
	deletedBy: string | null;
	/** null while the loader still owes the device's positions purge. */
	purgedAt: string | null;
}

/** The marker's state as the list shows it: the purge still running, or finished. */
export function markerStateLabel(marker: DeletedMarkerLike): 'Removing positions' | 'Removed' {
	return marker.purgedAt === null ? 'Removing positions' : 'Removed';
}

/**
 * Undo is usable only once the purge finished: lifting a marker mid-purge would
 * re-import the device while its old rows are still going.
 */
export function canUndoMarker(marker: DeletedMarkerLike): boolean {
	return marker.purgedAt !== null;
}

/** The deleted device's identifier in the list: its Traccar identifier when known, else its number. */
export function markerLabel(marker: DeletedMarkerLike): string {
	return marker.uniqueId ?? `Device #${marker.deviceId}`;
}
