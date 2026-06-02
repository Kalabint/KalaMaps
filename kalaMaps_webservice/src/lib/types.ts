export interface User {
	id: number;
	name: string;
	email: string;
	role: string;
}

export interface AuthResponse {
	success: boolean;
	message: string;
	user?: User;
	data?: unknown;
	cookies?: string;
	redirect?: string;
}
