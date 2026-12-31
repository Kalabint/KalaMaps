import type { DriveAlarm } from './driveAlarms';

/**
 * The position attributes each engine channel is read from, first one present
 * wins: the Teltonika IO number, then Traccar's own name (Position.java), then
 * the channel's name, which KalaMaps' GPX writes and an import keeps.
 */
export const ENGINE_ATTRS = {
	rpm: ['io36', 'rpm'],
	coolant: ['io32', 'coolantTemp', 'coolant'],
	throttle: ['io41', 'throttle'],
	load: ['io31', 'engineLoad', 'load']
} as const;

interface DriveRow {
	key: string;
	/** Absent: served to the pages, not drawn. */
	label?: string;
	unit?: string;
	color?: string;
	/** Position attributes, first one present wins; `column`: a position column instead. */
	attrs?: readonly string[];
	column?: string;
}

/** A drive chart's rows in display order, one entry each for the series query and the chart. */
export const DRIVE_ROWS = [
	{ key: 'kmh', label: 'Speed', unit: 'km/h', color: 'var(--km-accent)' },
	{
		key: 'height',
		label: 'Height',
		unit: 'm',
		color: 'var(--km-series-light)',
		column: 'altitude'
	},
	{
		key: 'heartRate',
		label: 'Heart rate',
		unit: 'bpm',
		color: 'var(--km-series-red)',
		attrs: ['heartRate']
	},
	{
		key: 'cadence',
		label: 'Cadence',
		unit: 'rpm',
		color: 'var(--km-series-violet)',
		attrs: ['cadence']
	},
	{ key: 'watts', label: 'Power', unit: 'W', color: 'var(--km-series-alt)', attrs: ['watts'] },
	{
		key: 'temperature',
		label: 'Temperature',
		unit: '°C',
		color: 'var(--km-series-speed)',
		attrs: ['temp1']
	},
	{
		key: 'rpm',
		label: 'RPM',
		unit: 'rpm',
		color: 'var(--km-series-amber)',
		attrs: ENGINE_ATTRS.rpm
	},
	{
		key: 'coolant',
		label: 'Coolant',
		unit: '°C',
		color: 'var(--km-series-red)',
		attrs: ENGINE_ATTRS.coolant
	},
	{
		key: 'throttle',
		label: 'Throttle',
		unit: '%',
		color: 'var(--km-series-purple)',
		attrs: ENGINE_ATTRS.throttle
	},
	{
		key: 'load',
		label: 'Engine load',
		unit: '%',
		color: 'var(--km-series-teal)',
		attrs: ENGINE_ATTRS.load
	},
	{
		key: 'fuelRate',
		label: 'Fuel rate',
		unit: 'L/h',
		color: 'var(--km-series-green)',
		attrs: ['io60']
	},
	{ key: 'volts', label: '12 V', unit: 'V', color: 'var(--km-series-gold)', attrs: ['power'] },
	// a boolean, served as 1/0
	{ key: 'ignition', attrs: ['ignition'] }
] as const satisfies readonly DriveRow[];

type Col = (number | null)[];

/** /api/drives/series: a column per row that has a value, t in epoch ms. */
export type DriveSeries = Partial<Record<'t' | (typeof DRIVE_ROWS)[number]['key'], Col>> & {
	/** 1 on a point that carries noted values only: its nulls are not told, not silence. */
	note?: Col;
	/** Names of the other numbers the drive's positions carry. */
	others?: string[];
	/** Their columns, when asked for. */
	more?: Record<string, Col>;
	/** The drive's alarms, earliest first; absent where it has none. */
	alarms?: DriveAlarm[];
};
