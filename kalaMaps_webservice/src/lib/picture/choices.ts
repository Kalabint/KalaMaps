/** The sheet's choices, remembered on this device. */
import type { PictureChoices, PictureFormat, PictureGround } from './model';

const KEY = 'km-picture';
export const FORMATS: [PictureFormat, string][] = [
	['story', 'Story'],
	['square', 'Square'],
	['sticker', 'Sticker']
];
export const GROUNDS: [PictureGround, string][] = [
	['night', 'Night'],
	['day', 'Day']
];

/** Start and end are hidden unless the user has said otherwise. */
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
		hideEnds: kept.hideEnds !== false
	};
}

export function saveChoices(choices: PictureChoices): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(choices));
	} catch {
		// Blocked storage: the choice holds for this sheet.
	}
}
