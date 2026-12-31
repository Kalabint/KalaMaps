import { listConnections } from '$lib/server/connections';
import type { KmUserRecord } from '$lib/server/users';

export type AccountSource = 'Traccar' | 'OIDC' | '';

/**
 * Where accounts come from: a Traccar whose users this is (a connection that is data
 * source and issuer in one), another OIDC provider, or "" for a local one.
 */
export async function accountSources(): Promise<(user: KmUserRecord) => AccountSource> {
	const traccar = new Set(
		(await listConnections()).filter((c) => c.apiUrl && c.oidcIssuer).map((c) => c.oidcIssuer)
	);
	return (user) => (!user.oidcSub ? '' : traccar.has(user.oidcIssuer) ? 'Traccar' : 'OIDC');
}
