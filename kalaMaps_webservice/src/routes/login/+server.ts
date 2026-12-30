import { redirect, type RequestHandler } from '@sveltejs/kit';

/**
 * The login page is `/`. `/login` is the path people type or bookmark: without
 * this alias the auth gate sent it to `/?redirect=/login`, and the successful
 * login then landed on a 404. The query (e.g. `redirect`) is kept.
 */
export const GET: RequestHandler = ({ url }) => {
	throw redirect(303, `/${url.search}`);
};
