import { dateText } from '$lib/utils/dateLabels';

/** A service token this close to its expiry is flagged. */
export const TOKEN_WARN_DAYS = 14;

/** dd.mm.yyyy of an ISO date. */
export const day = (iso: string): string => dateText(new Date(iso));

/** Whole days until `iso`, 0 or less once it has passed; null without a date. */
export function daysLeft(iso: string | null): number | null {
	return iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000) : null;
}

/** A Traccar address without trailing slashes and without the /api or /api/oidc (issuer) suffix. */
export const stripApi = (url: string): string =>
	url
		.trim()
		.replace(/\/+$/, '')
		.replace(/\/api(\/oidc)?$/, '');
