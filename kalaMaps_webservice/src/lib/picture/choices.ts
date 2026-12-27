/** The sheet's choices, remembered on this device. */
import type { PictureChoices, PictureFormat, PictureGround } from './model';

const KEY = 'km-picture';
export const FORMATS: [PictureFormat, string][] = [
	['story', 'Story'],
	['square', 'Square'],
	['sticker', 'Sticker']
];
export const KINDS: [boolean, string][] = [
	[false, 'Picture'],
	[true, 'Video']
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

/** A review's picture: its own hiding switch, on at first; the others are a drive's. */
export const REVIEW_SWITCHES = [
	['hideUsual', 'Hide where it starts and ends most often'],
	['deviceName', 'Device name'],
	['placeNames', 'Place names'],
	['map', 'Map']
] as const;

/** Nothing is added unless the user has said otherwise. */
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
		placeNames: kept.placeNames === true,
		coordinates: kept.coordinates === true,
		hideUsual: kept.hideUsual !== false,
		map: kept.map === true,
		video: kept.video === true
	};
}

export function saveChoices(choices: PictureChoices): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(choices));
	} catch {
		// Blocked storage: the choice holds for this sheet.
	}
}
