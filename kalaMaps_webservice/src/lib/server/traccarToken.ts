/**
 * A Traccar service token, as the connection form needs it: what the token says
 * about itself, and whether a Traccar accepts it.
 *
 * A token Traccar issues is base64url of [1 byte signature length][signature][JSON],
 * the JSON holding the user id (`u`) and the expiry (`e`, an ISO date). Only
 * Traccar can check the signature; the expiry is readable by anyone who holds the
 * token. The static `web.serviceAccountToken` from traccar.xml is any string and
 * has no expiry: for it readTraccarToken returns null.
 */

export interface TraccarTokenInfo {
	/** When the token stops working; null when it carries no date. */
	expiresAt: Date | null;
	/** The Traccar user the token logs in as. */
	userId: number | null;
}

/** What a Traccar-issued token says about itself, or null when it is not one. No network. */
export function readTraccarToken(token: string): TraccarTokenInfo | null {
	const raw = token.trim();
	if (!raw || !/^[A-Za-z0-9_-]+=*$/.test(raw)) return null;
	const bytes = Buffer.from(raw, 'base64url');
	const signature = bytes[0];
	if (!signature || bytes.length <= 1 + signature) return null;
	let data: unknown;
	try {
		data = JSON.parse(bytes.subarray(1 + signature).toString('utf8'));
	} catch {
		return null;
	}
	if (!data || typeof data !== 'object' || !('u' in data)) return null;
	const { u, e } = data as { u?: unknown; e?: unknown };
	const when = typeof e === 'string' || typeof e === 'number' ? new Date(e) : null;
	return {
		expiresAt: when && !Number.isNaN(when.getTime()) ? when : null,
		userId: typeof u === 'number' ? u : null
	};
}

/** A Traccar address without trailing slashes and without the /api suffix. */
export function traccarBase(url: string): string {
	return url
		.trim()
		.replace(/\/+$/, '')
		.replace(/\/api$/, '');
}

/** The outcome of testTraccarToken, as the connection form shows it. */
export interface TokenTest {
	ok: boolean;
	/** Why the test stopped; set when ok is false. */
	error?: string;
	/** Traccar's version, once it answered. */
	version?: string;
	/** The user the token logs in as. */
	user?: { name: string; administrator: boolean; readonly: boolean };
	/** Devices the token's user can read. */
	devices?: number;
	/** ISO date the token expires; null when it carries none. */
	expiresAt: string | null;
}

const TIMEOUT_MS = 8000;

/** Whether a Traccar answers at an address, as the connection guide's first step shows it. */
export interface TraccarProbe {
	ok: boolean;
	/** The address without trailing slashes and /api: what the API URL is built on. */
	base: string;
	/** Traccar's version, when it answered. */
	version?: string;
	/** Why not; set when ok is false. */
	error?: string;
}

/** Ask whether a Traccar answers at `address` (its public /api/server). Reads only. */
export async function probeTraccar(address: string): Promise<TraccarProbe> {
	const base = traccarBase(address);
	if (!/^https?:\/\//i.test(base)) {
		return { ok: false, base, error: 'The address must start with http:// or https://.' };
	}
	try {
		const r = await fetch(`${base}/api/server`, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		if (!r.ok) return { ok: false, base, error: `${base} answered ${r.status} to /api/server.` };
		const version = String(((await r.json()) as { version?: unknown }).version ?? '');
		return { ok: true, base, version: version || undefined };
	} catch {
		return { ok: false, base, error: `No Traccar answers at ${base}.` };
	}
}

/**
 * Who `token` logs in as at the Traccar at `base`. Only the query parameter is answered:
 * to a Bearer header alone /session gives no user. The token is in the address, so no
 * caller puts that, or the error of this request, into a log or a message.
 */
function askSession(base: string, token: string): Promise<Response> {
	return fetch(`${base}/api/session?token=${encodeURIComponent(token)}`, {
		headers: { Accept: 'application/json' },
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
}

/**
 * The Traccar user a service token belongs to: what the token says, else what Traccar
 * answers (the static `web.serviceAccountToken` says nothing; its account has an id
 * no stored user has). null when neither tells.
 */
export async function traccarTokenUser(apiUrl: string, token: string): Promise<number | null> {
	const own = readTraccarToken(token)?.userId;
	if (own != null) return own;
	try {
		const r = await askSession(traccarBase(apiUrl), token);
		if (!r.ok) return null;
		const id = ((await r.json()) as { id?: unknown }).id;
		return typeof id === 'number' ? id : null;
	} catch {
		return null;
	}
}

/**
 * Ask the Traccar at `apiUrl` whether it accepts `token`: its version, the user
 * the token logs in as, and how many devices that user reads. Reads only.
 */
export async function testTraccarToken(apiUrl: string, token: string): Promise<TokenTest> {
	const info = readTraccarToken(token);
	const expiresAt = info?.expiresAt ? info.expiresAt.toISOString() : null;
	const probe = await probeTraccar(apiUrl);
	if (!probe.ok) return { ok: false, error: probe.error, expiresAt };
	const { base, version } = probe;
	const get = (path: string, headers: Record<string, string> = {}) =>
		fetch(`${base}/api${path}`, {
			headers: { Accept: 'application/json', ...headers },
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});

	try {
		const who = await askSession(base, token);
		if (!who.ok) {
			const expired = info?.expiresAt && info.expiresAt.getTime() < Date.now();
			return {
				ok: false,
				error: expired
					? 'Traccar rejects the token: it has expired.'
					: 'Traccar rejects the token.',
				version,
				expiresAt
			};
		}
		const u = (await who.json()) as { name?: string; administrator?: boolean; readonly?: boolean };
		const list = await get('/devices', { Authorization: `Bearer ${token}` });
		if (!list.ok) {
			return {
				ok: false,
				error: `Traccar answered ${list.status} to /api/devices.`,
				version,
				expiresAt
			};
		}
		const devices = (await list.json()) as unknown;
		return {
			ok: true,
			version,
			user: {
				name: u.name ?? '',
				administrator: u.administrator === true,
				readonly: u.readonly === true
			},
			devices: Array.isArray(devices) ? devices.length : 0,
			expiresAt
		};
	} catch {
		return { ok: false, error: `${base} stopped answering during the test.`, version, expiresAt };
	}
}
