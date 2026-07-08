import { browser } from '$app/environment';
import { redirect } from '@sveltejs/kit';
import { lastStatsTool } from '$lib/components/stats/tools';

// Returning users land in their last tool (client-side nav can read
// localStorage); everyone else gets the default. First-ever visitors see the
// tool menu — the tool pages open it when nothing is remembered yet.
export function load(): never {
	throw redirect(302, (browser && lastStatsTool()) || '/statistics/heatmap');
}
