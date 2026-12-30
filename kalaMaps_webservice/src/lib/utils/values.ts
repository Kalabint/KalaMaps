/**
 * The one table of what a position can hold: key, name and kind of value, with one
 * formatter per kind. Keys, names and units follow Traccar's position attributes;
 * speeds in km/h and lengths in km, as everywhere in this app. A further value is
 * one line here; a key that is not here shows its raw name and raw value.
 */
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { stamp } from '$lib/utils/dateLabels';

const num = (v: unknown, show: (n: number) => string): string =>
	typeof v === 'number' && isFinite(v) ? show(v) : String(v);

/** One decimal below 10, none where it says nothing: standing is "0 km/h". */
const speed = (kmh: number) => `${kmh < 10 ? Number(kmh.toFixed(1)) : Math.round(kmh)} km/h`;

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** 0..360 degrees as "90° E". */
export function compass(deg: number): string {
	const d = ((deg % 360) + 360) % 360;
	return `${Math.round(d)}° ${COMPASS[Math.round(d / 45) % 8]}`;
}

/** "lowBattery,sos" as "Low battery, SOS". */
const alarms = (v: string) =>
	v
		.split(',')
		.map((a) => {
			if (a === 'sos') return 'SOS';
			const words = a.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
			return words.charAt(0).toUpperCase() + words.slice(1);
		})
		.join(', ');

const KINDS = {
	text: (v: unknown) => String(v),
	number: (v: unknown) => num(v, (n) => String(Number(n.toFixed(1)))),
	yesNo: (v: unknown) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)),
	onOff: (v: unknown) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : String(v)),
	time: (v: unknown, timeZone?: string) => {
		const t = new Date(v as string | number);
		return isNaN(t.getTime()) ? String(v) : stamp(t, timeZone);
	},
	knots: (v: unknown) => num(v, (n) => speed(n * KNOTS_TO_KMH)),
	kmh: (v: unknown) => num(v, speed),
	km: (v: unknown) => num(v, (n) => `${(n / 1000).toFixed(1)} km`),
	metres: (v: unknown) => num(v, (n) => `${Math.round(n)} m`),
	volts: (v: unknown) => num(v, (n) => `${n.toFixed(1)} V`),
	percent: (v: unknown) => num(v, (n) => `${Math.round(n)} %`),
	litres: (v: unknown) => num(v, (n) => `${n.toFixed(2)} l`),
	litresHour: (v: unknown) => num(v, (n) => `${n.toFixed(2)} l/h`),
	kwh: (v: unknown) => num(v, (n) => `${n.toFixed(2)} kWh`),
	celsius: (v: unknown) => num(v, (n) => `${n.toFixed(1)} °C`),
	/** Milliseconds as a duration. */
	hours: (v: unknown) =>
		num(v, (n) => `${Math.floor(n / 3_600_000)} h ${Math.floor((n % 3_600_000) / 60_000)} m`),
	course: (v: unknown) => num(v, compass),
	coordinate: (v: unknown) => num(v, (n) => `${n.toFixed(5)}°`),
	alarm: (v: unknown) => alarms(String(v))
};

export type Kind = keyof typeof KINDS;

/** Key: name and kind. The order is the order the lists show. */
export const VALUES: Record<string, readonly [name: string, kind: Kind]> = {
	// This app's own: where it stands and what the server knows of the device.
	parkedSince: ['Parked since', 'time'],
	status: ['Status', 'text'],
	lastUpdate: ['Last update', 'time'],
	latitude: ['Latitude', 'coordinate'],
	longitude: ['Longitude', 'coordinate'],
	speed: ['Speed', 'knots'],
	course: ['Course', 'course'],
	altitude: ['Altitude', 'metres'],
	accuracy: ['Accuracy', 'metres'],
	valid: ['Valid', 'yesNo'],
	protocol: ['Protocol', 'text'],
	address: ['Address', 'text'],
	deviceTime: ['Device time', 'time'],
	fixTime: ['Fix time', 'time'],
	serverTime: ['Server time', 'time'],
	raw: ['Raw', 'text'],
	index: ['Index', 'number'],
	hdop: ['HDOP', 'number'],
	vdop: ['VDOP', 'number'],
	pdop: ['PDOP', 'number'],
	sat: ['Satellites', 'number'],
	satVisible: ['Visible satellites', 'number'],
	rssi: ['RSSI', 'number'],
	coolantTemp: ['Coolant temperature', 'celsius'],
	engineTemp: ['Engine temperature', 'number'],
	engineLoad: ['Engine load', 'number'],
	gps: ['GPS', 'number'],
	roaming: ['Roaming', 'yesNo'],
	event: ['Event', 'text'],
	alarm: ['Alarm', 'alarm'],
	odometer: ['Odometer', 'km'],
	serviceOdometer: ['Service odometer', 'km'],
	tripOdometer: ['Trip odometer', 'km'],
	hours: ['Engine hours', 'hours'],
	steps: ['Steps', 'number'],
	heartRate: ['Heart rate', 'number'],
	input: ['Input', 'number'],
	in1: ['Input 1', 'yesNo'],
	in2: ['Input 2', 'yesNo'],
	in3: ['Input 3', 'yesNo'],
	in4: ['Input 4', 'yesNo'],
	output: ['Output', 'number'],
	out1: ['Output 1', 'yesNo'],
	out2: ['Output 2', 'yesNo'],
	out3: ['Output 3', 'yesNo'],
	out4: ['Output 4', 'yesNo'],
	power: ['Supply voltage', 'volts'],
	battery: ['Tracker battery', 'volts'],
	batteryLevel: ['Battery level', 'percent'],
	fuel: ['Fuel', 'litres'],
	fuelUsed: ['Fuel used', 'litres'],
	fuelConsumption: ['Fuel consumption', 'litresHour'],
	fuelLevel: ['Fuel level', 'number'],
	energy: ['Energy', 'kwh'],
	energyLevel: ['Energy level', 'percent'],
	versionFw: ['Firmware version', 'text'],
	versionHw: ['Hardware version', 'text'],
	type: ['Type', 'text'],
	ignition: ['Ignition', 'onOff'],
	business: ['Business', 'yesNo'],
	flags: ['Flags', 'text'],
	antenna: ['Antenna', 'yesNo'],
	charge: ['Charge', 'yesNo'],
	ip: ['IP', 'text'],
	archive: ['Archive', 'yesNo'],
	distance: ['Distance', 'metres'],
	totalDistance: ['Total distance', 'km'],
	rpm: ['RPM', 'number'],
	vin: ['VIN', 'text'],
	approximate: ['Approximate', 'yesNo'],
	throttle: ['Throttle', 'number'],
	motion: ['Motion', 'yesNo'],
	armed: ['Armed', 'yesNo'],
	geofence: ['Geofence', 'text'],
	acceleration: ['Acceleration', 'number'],
	humidity: ['Humidity', 'number'],
	deviceTemp: ['Device temperature', 'number'],
	temp1: ['Temperature 1', 'number'],
	temp2: ['Temperature 2', 'number'],
	temp3: ['Temperature 3', 'number'],
	temp4: ['Temperature 4', 'number'],
	operator: ['Operator', 'text'],
	command: ['Command', 'text'],
	blocked: ['Blocked', 'yesNo'],
	lock: ['Lock', 'yesNo'],
	door: ['Door', 'yesNo'],
	axleWeight: ['Axle weight', 'number'],
	gSensor: ['G-sensor', 'text'],
	iccid: ['ICCID', 'text'],
	phone: ['Phone', 'text'],
	dtcs: ['DTCs', 'text'],
	obdSpeed: ['OBD speed', 'kmh'],
	obdOdometer: ['OBD odometer', 'km'],
	result: ['Command result', 'text'],
	driverUniqueId: ['Driver', 'text'],
	card: ['Card', 'text'],
	drivingTime: ['Driving time', 'hours'],
	color: ['Color', 'text'],
	image: ['Image', 'text'],
	video: ['Video', 'text'],
	audio: ['Audio', 'text'],
	speedLimit: ['Speed limit', 'knots'],
	network: ['Network', 'text'],
	note: ['Note', 'text']
};

const entry = (key: string) => (Object.hasOwn(VALUES, key) ? VALUES[key] : undefined);

export const valueName = (key: string): string => entry(key)?.[0] ?? key;
export const valueKind = (key: string): Kind => entry(key)?.[1] ?? 'text';

/** The value as shown; null when there is none. An object is one line of JSON. */
export function formatValue(key: string, v: unknown, timeZone?: string): string | null {
	if (v === null || v === undefined || v === '') return null;
	if (typeof v === 'object') return JSON.stringify(v);
	return KINDS[valueKind(key)](v, timeZone);
}
