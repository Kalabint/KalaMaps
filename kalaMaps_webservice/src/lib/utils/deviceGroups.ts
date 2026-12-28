/** The groups of a device menu: one per server, groups in name order. */
export interface MenuDevice {
	name: string;
	serverId: string;
	/** The server's own name; the id stands in where it has none. */
	serverName?: string;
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
