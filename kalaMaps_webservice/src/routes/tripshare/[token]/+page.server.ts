import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { createHash } from 'node:crypto';
import type { Actions, PageServerLoad } from './$types';
import {
	shareGateOpen,
	shareTokenOver,
	unlockShare,
	validateShareToken
} from '$lib/server/security/shareToken';
import { shareWindow } from '$lib/server/shareView';
import { isLiveWindow } from '$lib/shared/shareRules';
import {
	SESSION_COOKIE,
	sessionCookieOptions,
	validateSession
} from '$lib/server/security/session';
import { beginPasswordAttempt, passwordAttemptOk } from '$lib/server/security/rateLimiter';
import { clientAddress, clientKey } from '$lib/server/security/requestIdentity';
import { shareUnlockCookieName } from '$lib/shared/shareUnlock';
import { audit } from '$lib/server/security/audit';
import { getLayerConfig, kmQuery } from '$lib/server/storage/kalamapsDb';
import { sharedPlaces } from '$lib/server/storage/places';
import { resolveShareRelay } from '$lib/shared/relayDb';
import { driveRules } from '$lib/shared/trips';
import type { ShareTokenScope } from '$lib/server/security/shareToken';
import type { NamedPlace } from '$lib/utils/places';
import { logger } from '$lib/logger';

/** The names the link's switch shows; none when it is off or they cannot be read. */
async function linkPlaces(scope: ShareTokenScope): Promise<NamedPlace[]> {
	if (scope.placesUserId === null) return [];
	try {
		// Only a link from before links named their server needs the connection lookup:
		// a push device has no connection, and its page must not depend on one.
		const serverId = scope.serverId ?? (await resolveShareRelay(null))?.serverId;
		if (!serverId) return [];
		const { from, to, live } = shareWindow(scope);
		return await sharedPlaces(scope.placesUserId, serverId, scope.deviceId, from, to, live);
	} catch (e) {
		logger.warn('share page: place names skipped', {
			message: e instanceof Error ? e.message : String(e)
		});
		return [];
	}
}

/** The device's name, only for a link that shows it. */
async function linkName(scope: ShareTokenScope): Promise<string | null> {
	if (!scope.shows.name || !scope.serverId) return null;
	const r = await kmQuery<{ name: string }>(
		'SELECT name FROM km_devices WHERE server_id = $1 AND device_id = $2',
		[scope.serverId, scope.deviceId]
	);
	return r.rows[0]?.name ?? null;
}

/**
 * What a signed-in viewer's page carries beyond a guest's: that there is a way back into
 * the app, and nothing about who. A guest gets no key at all, so their page does not
 * tell that there is one. A check that fails counts as no.
 */
async function wayBack(cookies: RequestEvent['cookies']): Promise<{ back?: true }> {
	const token = cookies.get(SESSION_COOKIE);
	if (!token) return {};
	try {
		return (await validateSession(token)) ? { back: true } : {};
	} catch (e) {
		logger.warn('share page: session not checked', {
			message: e instanceof Error ? e.message : String(e)
		});
		return {};
	}
}

/**
 * Token-gated view page (PUBLIC). Resolves the share token server-side and hands
 * the page only the scope it may show — the token itself stays in the URL and is
 * never re-emitted. An unknown token is a 404; a link that is over (expired, ended,
 * or its maker without the device) is a 410 with nothing of it.
 */
export const load: PageServerLoad = async (event) => {
	const { params, request, cookies } = event;
	const back = await wayBack(cookies);
	// An answer for a signed-in viewer is theirs alone; no cache may hand it on.
	if (back.back) event.setHeaders({ 'cache-control': 'private, no-store' });
	const scope = await validateShareToken(params.token);
	if (!scope) {
		if (await shareTokenOver(params.token))
			throw error(410, { message: 'This link is over', ...back });
		throw error(404, { message: 'Not found', ...back });
	}

	// A link with a secret serves nothing of the share (no device, window or track)
	// until the unlock cookie is valid; the page then shows only the secret form.
	if (!shareGateOpen(params.token, scope, cookies.get(shareUnlockCookieName(params.token)))) {
		return { locked: true as const, ...back };
	}

	// Best-effort per-visit bookkeeping: one audit row + one counter bump per PAGE
	// open (the /tripshare/[token]/track poll is deliberately NOT counted). A failure here
	// must never break the public view, so the whole block is swallowed.
	const tokenHash = createHash('sha256').update(params.token).digest('hex');
	try {
		await audit({ id: null, username: 'share-link' }, 'share.visit', `device:${scope.deviceId}`, {
			// the resolved client (trusted proxy's X-Forwarded-For), as login-failed rows record
			ip: clientAddress(event),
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
		locked: false as const,
		...back,
		driveRules: driveRules(),
		viewFrom: scope.viewFrom.toISOString(),
		viewTo: scope.viewTo ? scope.viewTo.toISOString() : null,
		live: isLiveWindow(scope.viewTo),
		// The link stops working then: the page leaves the track at that moment.
		endsAt: scope.endsAt ? scope.endsAt.getTime() : null,
		name: await linkName(scope),
		speed: scope.shows.speed,
		// Zoom->LOD brackets for the client track loader (same pyramid as the map).
		layerConfig: await getLayerConfig(),
		places: await linkPlaces(scope)
	};
};

export const actions: Actions = {
	// Check the secret and, when right, set this link's unlock cookie. The candidate
	// is never logged or audited. Wrong secrets count in the shared password-failure
	// limiter: per client IP, plus a back-off per link (keyed by the token's hash).
	unlock: async (event) => {
		const { params, request, cookies } = event;
		const scope = await validateShareToken(params.token);
		if (!scope) throw error(404, { message: 'Not found', ...(await wayBack(cookies)) });
		const candidate = String((await request.formData()).get('secret') ?? '');
		if (!candidate) return fail(400, { unlockError: 'Enter the password.' });
		const ip = clientKey(event);
		const linkKey = `share:${createHash('sha256').update(params.token).digest('hex').slice(0, 16)}`;
		// Counted as a failure in the same tick as the check, before the scrypt, so a
		// parallel burst cannot all pass it; a right secret takes the count back and
		// clears this link's back-off (the address's other failures stay).
		if (beginPasswordAttempt(ip, linkKey) > 0)
			return fail(429, { unlockError: 'Too many wrong attempts, try again later.' });
		const value = await unlockShare(params.token, scope.secretHash, candidate);
		if (!value) return fail(403, { unlockError: 'Wrong password.' });
		passwordAttemptOk(ip, linkKey);
		cookies.set(shareUnlockCookieName(params.token), value, sessionCookieOptions(event));
		throw redirect(303, `/tripshare/${encodeURIComponent(params.token)}`);
	}
};
