import { writable } from 'svelte/store';

// Single registry of statistics tools: the panel menu, the tool headers and
// the /statistics last-tool redirect all read this list.

export interface StatsTool {
	href: string;
	icon: string;
	name: string;
	desc: string;
}

export const STATS_TOOLS: StatsTool[] = [
	{
		href: '/statistics',
		icon: 'timeline',
		name: 'Pulse',
		desc: 'Overview'
	},
	{
		href: '/statistics/drives',
		icon: 'directions_car',
		name: 'Drives',
		desc: 'Every trip, picked on a timeline'
	},
	{
		href: '/statistics/vehicle',
		icon: 'speed',
		name: 'Vehicle',
		desc: 'Fuel, 12 V battery and engine (OBD)'
	},
	{
		href: '/statistics/route-analysis',
		icon: 'route',
		name: 'Route analysis',
		desc: 'Speed heatmap along a route'
	},
	{
		href: '/statistics/fog',
		icon: 'cloud',
		name: 'Fog of war',
		desc: 'Where your tracks have been'
	},
	{
		href: '/statistics/heat',
		icon: 'local_fire_department',
		name: 'Heatmap',
		desc: 'Where your tracks go most'
	},
	{
		href: '/statistics/heatmap',
		icon: 'grid_on',
		name: 'Traffic map',
		desc: 'Speed & occupancy by cell'
	},
	{
		href: '/statistics/travel-time',
		icon: 'water_drop',
		name: 'Travel-time',
		desc: 'Reachability flood from a point'
	}
];

const LAST_TOOL_KEY = 'km_stats_last_tool';

/** Returning users skip the menu: the last opened tool, if still registered. */
export function lastStatsTool(): string | null {
	try {
		const href = localStorage.getItem(LAST_TOOL_KEY);
		return STATS_TOOLS.some((t) => t.href === href) ? href : null;
	} catch {
		return null;
	}
}

export function rememberStatsTool(href: string): void {
	try {
		localStorage.setItem(LAST_TOOL_KEY, href);
	} catch {
		/* storage unavailable — the menu shows instead */
	}
}

/**
 * "Open the tool menu" request counter. The bottom nav increments it when
 * Statistics is tapped while ALREADY on a /statistics page (navigating would
 * just redirect back to the same tool — a visual no-op); the mounted tool
 * page opens its inline menu and resets to 0.
 */
export const statsMenuRequest = writable(0);
