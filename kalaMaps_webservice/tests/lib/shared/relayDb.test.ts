import { describe, it, expect, vi, beforeEach } from 'vitest';

// relayDb talks to Postgres through its own pg.Pool. Stand in a fake km_connections
// so the share-link resolution rule runs for real against canned rows.
type Conn = {
	server_id: string;
	api_url: string | null;
	internal_base: string | null;
	service_token: string | null;
	enabled: boolean;
	oidc_issuer?: string | null;
};
let conns: Conn[] = [];

const usable = (c: Conn) =>
	c.enabled && !!c.service_token && (c.internal_base ?? c.api_url) !== null;

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
	let rows = conns.filter(usable);
	if (/WHERE server_id = \$1/.test(sql)) rows = rows.filter((c) => c.server_id === params[0]);
	rows = [...rows].sort((a, b) => a.server_id.localeCompare(b.server_id));
	const m = /LIMIT (\d+)/.exec(sql);
	if (m) rows = rows.slice(0, Number(m[1]));
	return { rowCount: rows.length, rows };
});

vi.mock('pg', () => ({
	default: {
		Pool: class {
			query = query;
			on() {}
		}
	}
}));

import {
	resolveShareRelay,
	resolveServerRelay,
	resolveTraccarRelay,
	enabledRelayServerIds
} from '../../../src/lib/shared/relayDb';

const conn = (server_id: string, over: Partial<Conn> = {}): Conn => ({
	server_id,
	api_url: `https://${server_id}.example.org/api`,
	internal_base: null,
	service_token: `token-${server_id}`,
	enabled: true,
	...over
});

describe('share link upstream (resolveShareRelay)', () => {
	beforeEach(() => {
		conns = [];
		query.mockClear();
	});

	it('a link with a server uses that connection while another one is enabled too', async () => {
		conns = [conn('alpha'), conn('beta')];
		const t = await resolveShareRelay('beta');
		expect(t?.serverId).toBe('beta');
		expect(t?.restApiBase).toBe('https://beta.example.org/api');
		expect(t?.wsUrl).toBe('wss://beta.example.org/api/socket');
		expect(t?.serviceToken).toBe('token-beta');
	});

	it('a link whose connection is disabled, removed or lacks a token gets nothing', async () => {
		conns = [conn('alpha'), conn('beta', { enabled: false }), conn('gamma', { service_token: '' })];
		expect(await resolveShareRelay('beta')).toBeNull();
		expect(await resolveShareRelay('gamma')).toBeNull();
		expect(await resolveShareRelay('gone')).toBeNull();
		// Never falls back to another connection for a link that names one.
		expect(await resolveServerRelay('beta')).toBeNull();
	});

	it('a link without a server falls back to the sole enabled connection', async () => {
		conns = [conn('alpha'), conn('beta', { enabled: false })];
		expect((await resolveShareRelay(null))?.serverId).toBe('alpha');
	});

	it('a link without a server gets nothing while several connections are enabled', async () => {
		conns = [conn('alpha'), conn('beta')];
		expect(await resolveShareRelay(null)).toBeNull();
	});

	it('prefers the internal base over the public URL, as the other resolvers do', async () => {
		conns = [conn('alpha', { internal_base: 'http://traccar-internal:8082' })];
		const t = await resolveShareRelay('alpha');
		expect(t?.restApiBase).toBe('http://traccar-internal:8082/api');
		expect(t?.wsUrl).toBe('ws://traccar-internal:8082/api/socket');
	});

	it('lists the connections that could serve a link, in order', async () => {
		conns = [conn('beta'), conn('alpha'), conn('gamma', { enabled: false })];
		expect(await enabledRelayServerIds()).toEqual(['alpha', 'beta']);
	});
});

describe("an account's live upstream (resolveTraccarRelay)", () => {
	it('takes the row with its issuer, else the row without one at that address', async () => {
		conns = [
			conn('alpha', { oidc_issuer: 'https://login.example.org' }),
			conn('beta', { oidc_issuer: null, internal_base: 'http://traccar:8082' })
		];
		expect((await resolveTraccarRelay('https://login.example.org'))?.serverId).toBe('alpha');
		// keyed by api_url, not by the internal base the socket uses
		expect((await resolveTraccarRelay('https://beta.example.org/api/oidc'))?.serverId).toBe('beta');
		// a row that names an issuer is not matched by its address
		expect(await resolveTraccarRelay('https://alpha.example.org/api/oidc')).toBeNull();
	});
});
