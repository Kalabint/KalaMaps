import { BlockList, isIP } from 'node:net';

/**
 * The trusted proxies and the host the browser addressed, shared by the pages
 * (server/security/requestIdentity) and the live socket (src/server.ts), which is
 * built outside SvelteKit: no $lib imports here.
 */

let cachedSpec: string | undefined;
let cachedList: BlockList | null = null;

function trustedList(): BlockList | null {
	const spec = process.env.KM_TRUSTED_PROXIES ?? '';
	if (spec === cachedSpec) return cachedList;
	cachedSpec = spec;
	cachedList = null;
	const list = new BlockList();
	let any = false;
	for (const raw of spec.split(',')) {
		const entry = raw.trim();
		if (!entry) continue;
		// One bad entry is skipped (and said so once per spec value): it must neither
		// widen trust ('192.0.2.5/' read as /0 trusted every IPv4 address) nor throw out
		// after cachedSpec is set, which would silently drop the valid entries too.
		try {
			const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(entry);
			if (!m) throw new Error('not address or address/prefix');
			const addr = normalise(m[1]); // ::ffff:a.b.c.d becomes a.b.c.d
			const family = isIP(addr) === 6 ? 'ipv6' : isIP(addr) === 4 ? 'ipv4' : null;
			if (!family) throw new Error('not an IP address');
			let prefix = m[2] === undefined ? undefined : Number(m[2]);
			// A mapped entry's prefix counts over the 128-bit form: keep the IPv4 part
			if (prefix !== undefined && /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(m[1])) {
				if (prefix < 96) throw new Error('prefix below 96 on a mapped address');
				prefix -= 96;
			}
			if (prefix === undefined) list.addAddress(addr, family);
			else if (prefix < 1 || prefix > (family === 'ipv4' ? 32 : 128)) {
				throw new Error('prefix out of range');
			} else {
				// By value, not by spelling: an IPv6 range that holds the whole IPv4-mapped
				// space (::/0, ::ffff:c000:205/32, 0:0:0:0:0:ffff:192.0.2.5/32, ::192.0.2.5/32 ...)
				// is matched by every IPv4 peer, so it would trust all of them.
				if (family === 'ipv6') {
					const probe = new BlockList();
					probe.addSubnet(addr, prefix, 'ipv6');
					if (probe.check('0.0.0.0', 'ipv4') && probe.check('255.255.255.255', 'ipv4')) {
						throw new Error('range covers every IPv4 address');
					}
				}
				list.addSubnet(addr, prefix, family);
			}
			any = true;
		} catch (err) {
			console.warn('KM_TRUSTED_PROXIES: ignoring entry', {
				entry,
				reason: err instanceof Error ? err.message : String(err)
			});
		}
	}
	if (any) cachedList = list;
	return cachedList;
}

/** Drops a zone id and unwraps an IPv4-mapped IPv6 address (::ffff:1.2.3.4). */
export function normalise(address: string): string {
	const a = address.trim().replace(/%.*$/, '');
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
	return mapped ? mapped[1] : a;
}

export function isTrusted(address: string): boolean {
	const list = trustedList();
	if (!list) return false;
	const a = normalise(address);
	const family = isIP(a);
	if (family === 0) return false;
	return list.check(a, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * The host:port the browser addressed, in lower case: X-Forwarded-Host when the socket
 * peer is a trusted proxy, else Host. `peer` is '' when the runtime cannot tell.
 */
export function addressedHost(
	peer: string,
	forwardedHost: string | null | undefined,
	host: string | null | undefined
): string | undefined {
	if (isTrusted(peer)) {
		const fwd = (forwardedHost ?? '').split(',')[0].trim();
		if (fwd) return fwd.toLowerCase();
	}
	return host?.toLowerCase();
}
