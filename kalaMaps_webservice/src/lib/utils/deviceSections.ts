/** A device list by server: the same number on two servers is two devices. */
export function serverSections<T extends { serverId: string }>(devices: T[]): [string, T[]][] {
	const m = new Map<string, T[]>();
	for (const d of devices) {
		if (!m.has(d.serverId)) m.set(d.serverId, []);
		m.get(d.serverId)!.push(d);
	}
	return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Headings once the whole list spans servers, so a row a search leaves keeps saying its server. */
export const severalServers = (devices: { serverId: string }[]): boolean =>
	new Set(devices.map((d) => d.serverId)).size > 1;
