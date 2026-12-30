/** The groups of a device menu: one per server, groups in name order. */
export interface MenuDevice {
	name: string;
	serverId: string;
	/** The server's own name; the id stands in where it has none. */
	serverName?: string;
}

/** A device of the statistics picker. */
export interface PickerDevice extends MenuDevice {
	key: string;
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

const byName = (a: MenuDevice, b: MenuDevice) => a.name.localeCompare(b.name);

export function deviceGroups<T extends MenuDevice>(
	devices: Iterable<T>,
	order: (a: T, b: T) => number = byName
): { label: string; devices: T[] }[] {
	const groups = new Map<string, { label: string; devices: T[] }>();
	for (const d of devices) {
		const label = d.serverName || d.serverId;
		const g = groups.get(label) ?? { label, devices: [] };
		g.devices.push(d);
		groups.set(label, g);
	}
	for (const g of groups.values()) g.devices.sort(order);
	return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}
