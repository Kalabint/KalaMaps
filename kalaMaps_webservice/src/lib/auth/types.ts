/**
 * Represents the structure of the user data returned by Traccar upon successful session verification or login.
 * Adjust properties based on the actual data structure provided by your Traccar API.
 */
export interface TraccarUser {
	id: number;
	name: string;
	email: string;
	readonly: boolean;
	administrator: boolean;
	map: string;
	latitude: number;
	longitude: number;
	zoom: number;
	twelveHourFormat: boolean;
	coordinateFormat: string;
	disabled: boolean;
	expirationTime: string | null; // ISO 8601 format or null
	deviceLimit: number;
	userLimit: number;
	deviceReadonly: boolean;
	limitCommands: boolean;
	poiLayer: string | null;
	password?: string; // Usually not included in session responses
	attributes: Record<string, any>;
	token?: string; // Optional token if provided
}

/**
 * Represents the structure of the user session stored in the application (e.g., in cookies or locals).
 * This might be a subset or transformation of TraccarUser.
 */
export interface UserSessionData extends TraccarUser {
	// Add any additional session-specific properties if needed
}

/**
 * Represents the credentials used for logging in.
 */
export interface LoginCredentials {
	username: string;
	password: string;
}

/**
 * Represents the common structure for authentication API responses.
 */
export interface AuthResponse<T = TraccarUser | null> {
	success: boolean;
	message: string;
	data?: T;
	cookies?: string; // Raw Set-Cookie header string from Traccar
}

/**
 * Represents the result of a session verification.
 */
export interface VerifySessionResult {
	success: boolean;
	message: string;
	data?: TraccarUser; // User data if session is valid
} 