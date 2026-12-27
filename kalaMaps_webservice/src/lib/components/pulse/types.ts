import type { Component } from 'svelte';
import type { TripEnds } from '$lib/utils/pulseRoutine';

/** A day of the all-devices list (/api/pulse without `device`). */
export interface FleetDayCell {
	day: string;
	distanceM: number;
	rows: number;
	lastFixMs: number | null;
}

/** A day of one device's read. */
export interface DayCell extends FleetDayCell {
	movingS: number;
	trips: number;
}

export interface Trip {
	day: string;
	startedAt: number;
	endedAt: number;
	durationS: number;
	distanceM: number;
	maxKmh: number;
	startLat?: number;
	startLon?: number;
	endLat?: number;
	endLon?: number;
}

export interface RoutineScore {
	score: number | null;
	hoursW: number;
	hoursB: number;
	usualHours: number;
}

export interface Routine {
	routine: RoutineScore & {
		range: { min: number; median: number; max: number; n: number } | null;
	};
	blocks: (RoutineScore & { from: number; to: number; possible: number })[];
	hourly: { days: string[]; scores: (number | null)[][]; unscored: [number, number][] };
	trips: {
		countW: number;
		usualPerWeek: number | null;
		medianKmW: number | null;
		medianKmB: number | null;
		binsW: number[];
		binsB: number[] | null;
		pointsW: [number, number, string][];
		pointsB: [number, number][] | null;
	};
	ends: TripEnds | null;
	thin: boolean;
	places: { size: number; visited: number; top: number[]; topCells: string[] } | null;
}

export interface Detail {
	trips: Trip[];
	series: [number, number][];
	/** [epoch ms, lon, lat, km/h] from the last pruned row on; null when it failed. */
	tail?: [number, number, number, number][] | null;
	/** null when not asked for (`parts`) or when that query failed. */
	speedBands: { label: string; seconds: number }[] | null;
	/** null when not asked for (`parts`) or when that query failed. */
	cellDiscovery: {
		newToday: number;
		/** Cells first logged in the chosen range. */
		newRange: number;
		/** The equally long window just before the range. */
		prevRange: number;
		totalEver: number;
	} | null;
}

/**
 * What a widget reads. `detail` (trips, series, tail) is loaded for every layout,
 * so it costs nothing to name; `speedBands` and `cellDiscovery` are the optional
 * parts of /api/pulse (its `parts` param); `routine` is /api/pulse/routine.
 */
export const WIDGET_NEEDS = ['detail', 'speedBands', 'cellDiscovery', 'routine'] as const;
export type WidgetNeed = (typeof WIDGET_NEEDS)[number];

export interface PulseWidgetDef {
	/** kebab-case, stable: it is what the saved layout stores. */
	id: string;
	title: string;
	/** One line for the Add widget list. */
	description: string;
	needs: readonly WidgetNeed[];
	defaultOn: boolean;
	/** Default position in the list. */
	order: number;
	/** Default width: spans every column instead of sitting in one. The user can override it. */
	wide?: boolean;
}

/** The one prop every widget gets. */
export interface PulseWidgetCtx {
	device: { key: string; name: string };
	tz: string;
	range: number;
	/** Local day labels of the range, oldest first. */
	days: string[];
	/** The device's rows for those days. */
	byDay: DayCell[];
	todayLabel: string | null;
	/** The selected day. */
	day: string;
	isToday: boolean;
	nowMs: number;
	/** Newest fix known for the device, live ones included. */
	lastFixMs: number | null;
	detail: Detail | null;
	routine: Routine | null;
	/** The loaded series with the live fixes merged in. */
	series: [number, number][];
	/** Distance increments of the live fixes alone. */
	liveExtra: [number, number][];
	hoverTrip: Trip | null;
	selectDay: (day: string) => void;
	setHoverTrip: (trip: Trip | null) => void;
}

export type PulseWidgetComponent = Component<{ ctx: PulseWidgetCtx }>;

export interface PulseWidgetEntry {
	def: PulseWidgetDef;
	component: PulseWidgetComponent;
}

/** A widget as shown: its definition and the width it resolved to. */
export interface PulseShownWidget {
	def: PulseWidgetDef;
	full: boolean;
}
