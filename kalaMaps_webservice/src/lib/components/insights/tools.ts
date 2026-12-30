import { writable } from 'svelte/store';
import { linkedTrip, urlSlice } from '$lib/utils/urlState';

// Single registry of statistics tools: the panel menu, the tool headers and
// the /statistics last-tool redirect all read this list.

export interface InsightsTool {
	href: string;
	icon: string;
	name: string;
	desc: string;
	/** Fleet-wide statistics: the server refuses them (403) to an account with no device grant. */
	needsStats?: boolean;
}

export const INSIGHTS_TOOLS: InsightsTool[] = [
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
		href: '/statistics/review',
		icon: 'calendar_month',
		name: 'Review',
		desc: 'A month or a year on the road'
	},
	{
		href: '/statistics/places',
		icon: 'place',
		name: 'Places',
		desc: 'Where you stay, and its name'
	},
	{
		href: '/statistics/route-analysis',
		icon: 'route',
		name: 'Route analysis',
		desc: 'Speed heatmap along a route',
		needsStats: true
	},
	{
		href: '/statistics/live-delta',
		icon: 'speed',
		name: 'Live delta',
		desc: 'Live travel against all history',
		needsStats: true
	}
];

/** The tools this account can use (see shared/statsAccess.ts). */
export function visibleInsightsTools(access: boolean): InsightsTool[] {
	return access ? INSIGHTS_TOOLS : INSIGHTS_TOOLS.filter((t) => !t.needsStats);
}

const LAST_TOOL_KEY = 'km_insights_last_tool';

/** Returning users skip the menu: the last opened tool, if still registered. */
export function lastInsightsTool(): string | null {
	try {
		const href = localStorage.getItem(LAST_TOOL_KEY);
		return INSIGHTS_TOOLS.some((t) => t.href === href) ? href : null;
	} catch {
		return null;
	}
}

/**
 * Whether a tool page opens with the menu over it: only with no last tool, and
 * not when the address asks for something to show (a device or drive the viewer
 * may see, or the route source), which the sheet would cover.
 */
export function insightsMenuOnArrival(
	url: URL,
	devices: readonly { serverId: string; id: number }[]
): boolean {
	if (lastInsightsTool() !== null) return false;
	return !linkedTrip(url, devices) && urlSlice('analysis').read(url).src !== 'route';
}

export function rememberInsightsTool(href: string): void {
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
export const insightsMenuRequest = writable(0);
