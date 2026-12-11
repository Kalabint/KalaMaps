/** What a phone needs to push to the public OsmAnd receiver (/api/osmand). */
export function phoneSetup(origin: string, uniqueId = '<device id>') {
	const url = `${origin}/api/osmand`;
	return {
		url,
		// Traccar's documented OsmAnd template; the id is the unique id the phone sends.
		osmand: `${url}?id=${uniqueId}&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}`
	};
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
