/** A device as Pulse, Review and Drives choose the one they open on. */
export interface PickerDevice {
	key: string;
	name: string;
	serverId: string;
	/** The server's own name; the id stands in where it has none. */
	serverName?: string;
	lastFixMs: number | null;
}

/** Where Review and Drives open: the linked device, else the main one, else the newest. */
export function startDevice(
	devices: readonly PickerDevice[],
	linked: string | null | undefined,
	main: string | null | undefined
): string | null {
	const named = [linked, main].find((key) => !!key && devices.some((d) => d.key === key));
	const newest = [...devices].sort((a, b) => (b.lastFixMs ?? 0) - (a.lastFixMs ?? 0))[0];
	return named ?? newest?.key ?? null;
}
