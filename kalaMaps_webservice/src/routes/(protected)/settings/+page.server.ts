import { redirect } from '@sveltejs/kit';

// /settings has no content of its own — land on the first page
export const load = () => {
	throw redirect(302, '/settings/devices');
};
