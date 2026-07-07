import { redirect } from '@sveltejs/kit';

// Old top-level path; the tool moved under the statistics hub.
export function load(): never {
	throw redirect(301, '/statistics/travel-time');
}
