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
		href: '/statistics/heatmap',
		icon: 'grid_on',
		name: 'Heatmap',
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
