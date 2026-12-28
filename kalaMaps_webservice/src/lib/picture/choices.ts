/** The sheet's choices, remembered on this device. */
import type { PictureChoices, PictureFormat, PictureGround, PictureKind } from './model';

const KEY = 'km-picture-2';
export const FORMATS: [PictureFormat, string][] = [
	['story', 'Story'],
	['square', 'Square'],
	['sticker', 'Sticker']
];
export const KINDS: [PictureKind, string][] = [
	['picture', 'Picture'],
	['video', 'Video'],
	['gpx', 'GPX']
];
export const GROUNDS: [PictureGround, string][] = [
	['night', 'Night'],
	['day', 'Day']
];

export const SWITCHES = [
	['deviceName', 'Device name'],
	['placeNames', 'Place names'],
	['coordinates', 'Coordinates'],
	['map', 'Map']
] as const;

/** A review's picture has no coordinates. */
export const REVIEW_SWITCHES = [
	['deviceName', 'Device name'],
	['placeNames', 'Place names'],
	['map', 'Map']
] as const;

export const GPX_SWITCHES = [
	['times', 'Times'],
	['speed', 'Speed'],
	['height', 'Height'],
	['other', 'Other values'],
	['deviceName', 'Device name']
] as const;

/**
 * Place names are on; device name and coordinates are added only when the user says so. A
 * GPX file is a record of the drive, so its measurements are on.
 */
export function loadChoices(): PictureChoices {
	let kept: Partial<PictureChoices> = {};
	try {
		kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
	} catch {
		// Unreadable or blocked storage: the defaults.
	}
	return {
		format: FORMATS.some(([f]) => f === kept.format) ? kept.format! : 'story',
		ground: GROUNDS.some(([g]) => g === kept.ground) ? kept.ground! : 'night',
		deviceName: kept.deviceName === true,
		placeNames: kept.placeNames !== false,
		coordinates: kept.coordinates === true,
		map: kept.map === true,
		kind: KINDS.some(([k]) => k === kept.kind) ? kept.kind! : 'picture',
		times: kept.times !== false,
		speed: kept.speed !== false,
		height: kept.height !== false,
		other: kept.other === true
	};
}

export function saveChoices(choices: PictureChoices): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(choices));
	} catch {
		// Blocked storage: the choice holds for this sheet.
	}
}
