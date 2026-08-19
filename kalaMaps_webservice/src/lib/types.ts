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

/**
 * Live per-device detail for the map sidebar row — the shape /api/devices/details
 * returns and $lib/stores/deviceInfo merges the WS feed into.
 */
export interface DeviceDetail {
	deviceId: number;
	/** Traccar connection status: online | offline | unknown. */
	status: string;
	/** When Traccar last HEARD from the device — its receive clock, so monotonic. */
	lastUpdate: string | null;
	uniqueId: string | null;
	phone: string | null;
	model: string | null;
	contact: string | null;
	category: string | null;
	/** Battery charge in percent, from the last position; null when unreported. */
	battery: number | null;
	/** Whether that last position reported the device as charging. */
	charging: boolean | null;
	/**
	 * External supply voltage in volts (Traccar `power`) — for a hardwired/OBD
	 * tracker this IS the vehicle's lead battery, so it replaces the percent
	 * readout. null for phones, which report no external supply.
	 */
	supplyVolts: number | null;
	/** Ignition state of a hardwired tracker: with it on, the alternator is charging. */
	ignition: boolean | null;
}

export interface AuthResponse {
	success: boolean;
	message: string;
	user?: User;
	data?: unknown;
	cookies?: string;
	redirect?: string;
}
