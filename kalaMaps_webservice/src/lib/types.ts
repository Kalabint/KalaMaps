export interface User {
	id: number;
	name: string;
	email: string;
	role: string;
}

/**
 * Authenticated user identity, sourced from the Traccar OIDC userinfo endpoint.
 * The endpoint returns exactly these three claims (sub = Traccar user id as string).
 */
export interface SessionUser {
	sub: string;
	name: string;
	email: string;
}

export interface AuthResponse {
	success: boolean;
	message: string;
	user?: User;
	data?: unknown;
	cookies?: string;
	redirect?: string;
}
