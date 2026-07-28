import type { UserPrefs } from '$lib/userPrefs';

export interface User {
	id: number;
	name: string;
	email: string;
	role: string;
}

/**
 * Authenticated user identity from km_users (kalamaps_db).
 * oidcSub is the Traccar user id as string for OIDC-provisioned accounts,
 * null for local accounts.
 */
export interface SessionUser {
	id: number;
	username: string;
	name: string;
	email: string;
	isAdmin: boolean;
	oidcSub: string | null;
	/** IdP issuer the account was provisioned by (login provenance); null = local. */
	oidcIssuer: string | null;
	/** Per-user UI preferences (km_users.prefs), normalized — see $lib/userPrefs. */
	prefs: UserPrefs;
}

export interface AuthResponse {
	success: boolean;
	message: string;
	user?: User;
	data?: unknown;
	cookies?: string;
	redirect?: string;
}
