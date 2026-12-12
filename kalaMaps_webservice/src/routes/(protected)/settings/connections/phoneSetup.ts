import { qrQuery, type QrParams } from '$lib/shared/phoneQr';

/** What a phone needs to push to the public OsmAnd receiver (/api/osmand). */
export function phoneSetup(origin: string, uniqueId?: string) {
	// A real id is URL-encoded (auto-registered ids may carry '#', '&', '=' or spaces);
	// without one the template keeps a readable placeholder for the user to replace.
	const id = uniqueId === undefined ? '<device id>' : encodeURIComponent(uniqueId);
	const url = `${origin}/api/osmand`;
	return {
		url,
		// Traccar's documented OsmAnd template; the id is the unique id the phone sends.
		osmand: `${url}?id=${id}&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}`
	};
}

/**
 * What Traccar Client reads from a scanned QR (configuration_service.dart applyUri): the
 * server URL is origin + path, the query sets the id and the settings in params (the
 * saved osmand.qr_params); a setting left out keeps the client's own value.
 */
export function phoneQrUrl(origin: string, uniqueId: string, params: QrParams): string {
	const q = qrQuery(params);
	return `${origin}/api/osmand?id=${encodeURIComponent(uniqueId)}${q ? `&${q}` : ''}`;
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

/** The message of a failed API answer: SvelteKit's { message }, else the status line. */
export async function errorOf(res: Response): Promise<string> {
	return res
		.json()
		.then((e) => e?.message ?? e?.error)
		.catch(() => null)
		.then((m) => m ?? `${res.status} ${res.statusText}`);
}
