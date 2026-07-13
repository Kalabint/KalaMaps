import { error } from '@sveltejs/kit';
import { createHash } from 'node:crypto';
import type { PageServerLoad } from './$types';
import { validateShareToken } from '$lib/server/security/shareToken';
import { audit } from '$lib/server/security/audit';
import { getLayerConfig, kmQuery } from '$lib/server/storage/kalamapsDb';

/**
 * Token-gated view page (PUBLIC). Resolves the share token server-side and hands
 * the page only the scope it may show — the token itself stays in the URL and is
 * never re-emitted. An unknown/expired token is a 404 (indistinguishable from a
 * never-existent one).
 */
export const load: PageServerLoad = async ({ params, request, getClientAddress }) => {
	const scope = await validateShareToken(params.token);
	if (!scope) throw error(404, 'Not found');

	// Best-effort per-visit bookkeeping: one audit row + one counter bump per PAGE
	// open (the /tripshare/[token]/track poll is deliberately NOT counted). A failure here
	// must never break the public view, so the whole block is swallowed.
	const tokenHash = createHash('sha256').update(params.token).digest('hex');
	try {
		let ip = '';
		try {
			ip = getClientAddress();
		} catch {
			/* no client address available (e.g. prerender) — leave it blank */
		}
		await audit({ id: null, username: 'share-link' }, 'share.visit', `device:${scope.deviceId}`, {
			ip,
			user_agent: request.headers.get('user-agent') ?? '',
			token_hash_prefix: tokenHash.slice(0, 12)
		});
		await kmQuery(
			`UPDATE km_share_tokens SET visit_count = visit_count + 1, last_visit_at = now()
			  WHERE token_hash = $1`,
			[tokenHash]
		);
	} catch {
		/* best-effort: visit bookkeeping never gates the shared view */
	}

	return {
		deviceId: scope.deviceId,
		viewFrom: scope.viewFrom.toISOString(),
		viewTo: scope.viewTo ? scope.viewTo.toISOString() : null,
		// Zoom->LOD brackets for the client track loader (same pyramid as the map).
		layerConfig: await getLayerConfig()
	};
};
