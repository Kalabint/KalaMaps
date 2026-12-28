import type { PageServerLoad } from './$types';
import { listKeys } from '$lib/server/security/apiKeys';
import { isHttps, requestHost } from '$lib/server/security/requestIdentity';

// The viewer's own keys: no admin gate. `server` is the address the browser used,
// for the examples (url.origin reads https on a plain-http request, see csrfGuard).
export const load: PageServerLoad = async (event) => ({
	keys: await listKeys(event.locals.user!.id),
	server: `${isHttps(event) ? 'https' : 'http'}://${requestHost(event)}`
});
