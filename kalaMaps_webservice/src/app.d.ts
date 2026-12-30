// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces
import type { SessionUser } from '$lib/types';

declare global {
	namespace App {
		interface Error {
			message: string;
			/** No answer from the server, set by hooks.client.ts. */
			connectionLost?: boolean;
			/** A signed-in viewer's share page has a way back into the app. */
			back?: true;
		}
		interface Locals {
			user?: SessionUser;
			/** The token of the session that authenticated the request. */
			sessionToken?: string;
			/** Set when an access key, not a session, authenticated the request. */
			apiKey?: { id: number };
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
