// What a share link may show (docs/design/sharing.md): the right of whoever made
// it, the maker's switches and the window that is visible. Read by the web app and
// by the raw-node WS relay, so dependency-free like the other relay modules.

// Account `u` holds link `t`'s device: every one for an administrator.
const HOLDS = `(u.is_admin OR (
	         EXISTS (SELECT 1 FROM km_device_access a WHERE a.user_id = u.id
	                  AND a.server_id = t.server_id AND a.device_id = t.device_id AND a.kind = 'allow')
	     AND NOT EXISTS (SELECT 1 FROM km_device_access b WHERE b.user_id = u.id
	                  AND b.server_id = t.server_id AND b.device_id = t.device_id AND b.kind = 'block')))`;

/** Whether the maker of link `t` holds its device, whatever state the account is in. */
export const SHARE_HELD_SQL = `EXISTS (SELECT 1 FROM km_users u WHERE u.id = t.created_by AND ${HOLDS})`;

/**
 * Whether the account that made link `t` may still show its device: enabled, not
 * expired and holding the device. A link without a maker (made by a phone with its
 * Traccar token, or before links named one) has no account to check.
 */
export const SHARE_RIGHT_SQL = `(t.created_by IS NULL OR EXISTS (
	SELECT 1 FROM km_users u WHERE u.id = t.created_by AND NOT u.disabled
	   AND (u.expires_at IS NULL OR u.expires_at > now()) AND ${HOLDS}))`;

/** A link of `km_share_tokens t` that works. */
export const SHARE_ALIVE_SQL = `t.revoked_at IS NULL
	AND (t.expires_at IS NULL OR t.expires_at > now()) AND ${SHARE_RIGHT_SQL}`;

export interface ShareShows {
	/** The device's name, on the page. */
	name: boolean;
	speed: boolean;
	/** The maker's place the live car is expected at; null = no way ahead. */
	to: number | null;
}

/** km_share_tokens.shows; NULL (a link made without switches) is what such a link shows. */
export function parseShows(stored: unknown): ShareShows {
	const s = (stored ?? {}) as Partial<Record<keyof ShareShows, unknown>>;
	return {
		name: s.name === true,
		speed: s.speed !== false,
		to: typeof s.to === 'number' ? s.to : null
	};
}

/** Live while the window has no end, or one that is still to come. */
export function isLiveWindow(viewTo: Date | null, now: number = Date.now()): boolean {
	return viewTo === null || viewTo.getTime() > now;
}
