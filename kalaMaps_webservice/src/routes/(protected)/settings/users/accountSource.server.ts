import { listConnections, userIssuer } from '$lib/server/connections';
import type { KmUserRecord } from '$lib/server/users';

export type AccountSource = 'Traccar' | 'OIDC' | '';

/**
 * Where accounts come from: a Traccar whose users this is (keyed by what userIssuer says
 * of its connection), another OIDC provider, or "" for a local one.
 */
export async function accountSources(): Promise<(user: KmUserRecord) => AccountSource> {
	const issuers = (await listConnections()).map(({ serverId, apiUrl, oidcIssuer }) =>
		// an address that names no issuer keys no accounts
		apiUrl ? userIssuer({ serverId, apiUrl, oidcIssuer }).catch(() => null) : null
	);
	const traccar = new Set(await Promise.all(issuers));
	return (user) => (!user.oidcSub ? '' : traccar.has(user.oidcIssuer) ? 'Traccar' : 'OIDC');
}
