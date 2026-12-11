import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Shared by the SvelteKit app (via $lib) and the raw-node WS relay (src/server.ts,
// compiled by plain tsc) — keep this module dependency-free: node:crypto only.

/**
 * The cookie that unlocks ONE secret-protected share link. One name per link
 * (a hash of the token, never the token itself), so unlocking several links in
 * one browser does not overwrite anything. Path=/ so the same cookie reaches both
 * /tripshare/<token>[/track] and the /ws/traccar upgrade.
 */
export function shareUnlockCookieName(token: string): string {
	return 'kmsh_' + createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * The cookie value: HMAC-SHA256 over the link's token hash, keyed by the stored
 * secret hash. Needs no store of its own, and the key changes whenever the secret
 * is set again or cleared, so every earlier cookie stops validating.
 */
export function shareUnlockValue(token: string, secretHash: string): string {
	const tokenHash = createHash('sha256').update(token).digest('hex');
	return createHmac('sha256', secretHash).update(`share-unlock:${tokenHash}`).digest('hex');
}

/** Constant-time check of a presented cookie value against the link's secret hash. */
export function shareUnlockValid(
	token: string,
	secretHash: string,
	presented: string | undefined
): boolean {
	if (!presented) return false;
	const a = Buffer.from(presented);
	const b = Buffer.from(shareUnlockValue(token, secretHash));
	return a.length === b.length && timingSafeEqual(a, b);
}
