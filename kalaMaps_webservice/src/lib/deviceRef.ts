/**
 * Device identity — the single owner of the (serverId, deviceId) pair and its
 * wire encoding. A device_id is unique only WITHIN a Traccar server, so the same
 * number on two servers is two distinct devices. Both planes import this module —
 * the server (authz, tile/replay queries) and the client (selection, URLs, the
 * deck.gl filter) — so the "serverId:deviceId" format is defined in exactly one
 * place. No side effects, no server/client-only deps: safe to import anywhere.
 */
export interface DeviceRef {
	serverId: string;
	deviceId: number;
}

// server_id is alnum/hex (no colon), so ':' is an unambiguous separator.
const SEP = ':';

/** Encode a ref as a stable key/token: "serverId:deviceId". */
export function deviceRefKey(ref: DeviceRef): string {
	return `${ref.serverId}${SEP}${ref.deviceId}`;
}

/** Decode a "serverId:deviceId" token; null if it isn't one. */
export function parseDeviceRefKey(token: string): DeviceRef | null {
	const i = token.lastIndexOf(SEP);
	if (i <= 0) return null;
	const deviceId = parseInt(token.slice(i + 1));
	if (isNaN(deviceId)) return null;
	return { serverId: token.slice(0, i), deviceId };
}

/** Encode a selection as the `device_ids` query value (CSV of keys). */
export function encodeDeviceRefs(refs: DeviceRef[]): string {
	return refs.map(deviceRefKey).join(',');
}

/** Parse the `device_ids` CSV; tokens that are not "serverId:deviceId" are dropped. */
export function parseDeviceRefs(csv: string): DeviceRef[] {
	return csv
		.split(',')
		.map((tok) => parseDeviceRefKey(tok.trim()))
		.filter((ref) => ref !== null);
}
