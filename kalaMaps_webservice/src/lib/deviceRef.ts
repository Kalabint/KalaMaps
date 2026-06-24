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

/** Decode a "serverId:deviceId" token; null if it isn't one (e.g. a bare id). */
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

/**
 * Parse the `device_ids` CSV grammar into server-qualified refs plus any bare
 * (legacy, server-less) ids — returned separately because a bare id can't name a
 * server, so the caller decides how to resolve it. Order preserved, blanks dropped.
 */
export function parseDeviceRefs(csv: string): { refs: DeviceRef[]; bareIds: number[] } {
	const refs: DeviceRef[] = [];
	const bareIds: number[] = [];
	for (const raw of csv.split(',')) {
		const tok = raw.trim();
		if (!tok) continue;
		const ref = parseDeviceRefKey(tok);
		if (ref) {
			refs.push(ref);
		} else {
			const id = parseInt(tok);
			if (!isNaN(id)) bareIds.push(id);
		}
	}
	return { refs, bareIds };
}
