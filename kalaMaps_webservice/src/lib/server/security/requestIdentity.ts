import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { logger } from '$lib/logger';

/**
 * Who sent this request, and over which scheme.
 *
 * The same image is reached directly over plain http (socket peer = the client)
 * and through a TLS reverse proxy (socket peer = the proxy, which forwards
 * X-Forwarded-For / -Proto / -Host). adapter-node's ORIGIN, PROTOCOL_HEADER and
 * ADDRESS_HEADER take one fixed value for both paths, so they stay unset and the
 * forwarded headers are read here instead, and only from a peer listed in
 * KM_TRUSTED_PROXIES (comma list of IPs/CIDRs, default empty = trust none). A direct
 * client can therefore not spoof any of them.
 */

type Event = {
	request: Request;
	getClientAddress: () => string;
	/** adapter-node passes { req }; read for the socket's own TLS state. */
	platform?: unknown;
};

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
			logger.warn('KM_TRUSTED_PROXIES: ignoring entry', {
				entry,
				reason: err instanceof Error ? err.message : String(err)
			});
		}
	}
	if (any) cachedList = list;
	return cachedList;
}

/** Drops a zone id and unwraps an IPv4-mapped IPv6 address (::ffff:1.2.3.4). */
function normalise(address: string): string {
	const a = address.trim().replace(/%.*$/, '');
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
	return mapped ? mapped[1] : a;
}

function isTrusted(address: string): boolean {
	const list = trustedList();
	if (!list) return false;
	const a = normalise(address);
	const family = isIP(a);
	if (family === 0) return false;
	return list.check(a, family === 6 ? 'ipv6' : 'ipv4');
}

/** The socket peer; '' when the runtime cannot tell (same guard as the share page). */
function peerAddress(event: Event): string {
	try {
		return normalise(event.getClientAddress());
	} catch {
		return '';
	}
}

function peerIsTrusted(event: Event): boolean {
	const peer = peerAddress(event);
	return peer !== '' && isTrusted(peer);
}

/**
 * The client's address: the socket peer, or, when the peer is a trusted proxy, the
 * right-most X-Forwarded-For entry that is not itself a trusted proxy. An unusable
 * header falls back to the peer.
 */
export function clientAddress(event: Event): string {
	const peer = peerAddress(event);
	if (peer === '' || !isTrusted(peer)) return peer;
	const chain = (event.request.headers.get('x-forwarded-for') ?? '')
		.split(',')
		.map(normalise)
		.filter(Boolean);
	for (let i = chain.length - 1; i >= 0; i--) {
		if (isIP(chain[i]) === 0) return peer;
		if (!isTrusted(chain[i])) return chain[i];
	}
	return peer;
}

/**
 * https when a trusted proxy that sent X-Forwarded-Proto says so, else when the request
 * itself arrived on a TLS socket (src/server.ts with USE_HTTPS). The socket is looked at
 * only when no forwarded proto is present: a trusted proxy that speaks TLS to the app
 * while the browser used http must not get Secure cookies.
 */
export function isHttps(event: Event): boolean {
	if (peerIsTrusted(event)) {
		const proto = (event.request.headers.get('x-forwarded-proto') ?? '').split(',')[0].trim();
		if (proto) return proto.toLowerCase() === 'https';
	}
	const socket = (event.platform as { req?: IncomingMessage } | undefined)?.req?.socket as
		| TLSSocket
		| undefined;
	return socket?.encrypted === true;
}

/** The host:port the browser addressed: X-Forwarded-Host from a trusted proxy, else Host. */
export function requestHost(event: Event): string {
	if (peerIsTrusted(event)) {
		const fwd = (event.request.headers.get('x-forwarded-host') ?? '').split(',')[0].trim();
		if (fwd) return fwd.toLowerCase();
	}
	return (event.request.headers.get('host') ?? new URL(event.request.url).host).toLowerCase();
}

/**
 * scheme://host[:port] as the browser addressed this server, for links that leave it.
 * Not event.url.origin, which reads https on a plain-http server. The Origin header
 * where it names that host, else the scheme as far as it can be told here.
 */
export function requestOrigin(event: Event): string {
	const host = requestHost(event);
	try {
		const origin = new URL(event.request.headers.get('origin') ?? '');
		if (/^https?:$/.test(origin.protocol) && origin.host.toLowerCase() === host) {
			return origin.origin;
		}
	} catch {
		// none, or "null"
	}
	return `${isHttps(event) ? 'https' : 'http'}://${host}`;
}

/** Expands an IPv6 text address to eight hextets, or null when it is not one. */
function hextets(address: string): number[] | null {
	let a = address;
	const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
	if (tail) {
		const hi = ((+tail[1] << 8) | +tail[2]).toString(16);
		const lo = ((+tail[3] << 8) | +tail[4]).toString(16);
		a = a.slice(0, tail.index) + `${hi}:${lo}`;
	}
	const halves = a.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
	if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
	const all = [...head, ...Array<string>(fill).fill('0'), ...rest].map((h) => parseInt(h, 16));
	return all.length === 8 && all.every((n) => Number.isFinite(n)) ? all : null;
}

/**
 * Key for per-address limits: an IPv4 address as is, an IPv6 address cut to its /64
 * (one subscriber owns a whole /64, so per-address keys would be free to rotate).
 */
export function limitKey(address: string): string {
	const a = normalise(address);
	if (isIP(a) !== 6) return a || 'unknown';
	const h = hextets(a);
	return h
		? `${h
				.slice(0, 4)
				.map((n) => n.toString(16))
				.join(':')}::/64`
		: a;
}

/** Limiter key for the request's client. */
export function clientKey(event: Event): string {
	return limitKey(clientAddress(event));
}
