import { BlockList, isIP } from 'node:net';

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
		const [addr, prefix] = entry.split('/');
		const family = isIP(addr) === 6 ? 'ipv6' : isIP(addr) === 4 ? 'ipv4' : null;
		if (!family) continue;
		if (prefix === undefined) list.addAddress(addr, family);
		else list.addSubnet(addr, Number(prefix), family);
		any = true;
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

/** True only for a trusted proxy that says the client connection was https. */
export function isHttps(event: Event): boolean {
	if (!peerIsTrusted(event)) return false;
	const proto = (event.request.headers.get('x-forwarded-proto') ?? '').split(',')[0];
	return proto.trim().toLowerCase() === 'https';
}

/** The host:port the browser addressed: X-Forwarded-Host from a trusted proxy, else Host. */
export function requestHost(event: Event): string {
	if (peerIsTrusted(event)) {
		const fwd = (event.request.headers.get('x-forwarded-host') ?? '').split(',')[0].trim();
		if (fwd) return fwd.toLowerCase();
	}
	return (event.request.headers.get('host') ?? new URL(event.request.url).host).toLowerCase();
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
