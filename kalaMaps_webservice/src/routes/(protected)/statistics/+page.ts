import { redirect } from '@sveltejs/kit';

// No hub landing: /statistics IS the heatmap; StatsTabs switches tools.
export function load(): never {
	throw redirect(302, '/statistics/heatmap');
}
