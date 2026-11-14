import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The vehicle figures live on the device overview (Pulse); old links land there. */
export const load: PageLoad = ({ url }) => {
	throw redirect(308, `/statistics${url.search}`);
};
