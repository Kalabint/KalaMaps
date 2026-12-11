/** What a phone needs to push to the public OsmAnd receiver (/api/osmand). */
export function phoneSetup(origin: string, uniqueId = '<device id>') {
	const url = `${origin}/api/osmand`;
	return {
		url,
		// Traccar's documented OsmAnd template; the id is the unique id the phone sends.
		osmand: `${url}?id=${uniqueId}&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}`
	};
}

/**
 * What Traccar Client reads from a scanned QR (configuration_service.dart applyUri): the
 * server URL is origin + path, the query sets the id and the tracking defaults, which
 * mirror the client's own defaults (preferences.dart). The id is encoded; ints and the
 * 'true'/'false' booleans are in the formats the client parses.
 */
export function phoneQrUrl(origin: string, uniqueId: string): string {
	const q = `id=${encodeURIComponent(uniqueId)}&accuracy=highest&distance=1&interval=1&angle=15&heartbeat=3000&wakelock=true&stop_detection=false`;
	return `${origin}/api/osmand?${q}`;
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 12 crypto-random lowercase letters and digits (rejection sampling: no modulo bias). */
export function generatePhoneId(length = 12): string {
	let id = '';
	const limit = 256 - (256 % ID_ALPHABET.length);
	while (id.length < length) {
		for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
			if (b < limit && id.length < length) id += ID_ALPHABET[b % ID_ALPHABET.length];
		}
	}
	return id;
}
