/**
 * The share sheet's choices, remembered on this device. The link and the picture
 * have one value each for what both show: the device's name and the places'.
 */
import type { PictureChoices, PictureFormat, PictureGround, PictureKind } from './model';

export type ShareTab = 'link' | PictureKind;

export interface ShareChoices extends PictureChoices {
	/** The tab last used for a drive. */
	tab: ShareTab;
	/** The link's page alone: speed, the way ahead and the place it leads to. */
	linkSpeed: boolean;
	/** The last known position on a live link from "now". */
	lastPosition: boolean;
	way: boolean;
	placeId: number | null;
}

const KEY = 'km-share-3';
export const FORMATS: [PictureFormat, string][] = [
	['story', 'Story'],
	['square', 'Square'],
	['sticker', 'Sticker']
];
export const TABS: [ShareTab, string][] = [
	['link', 'Link'],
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
	['placeNames', 'Names of my places'],
	['coordinates', 'Coordinates'],
	['map', 'Map']
] as const;

/** A review's picture has no coordinates. */
export const REVIEW_SWITCHES = [
	['deviceName', 'Device name'],
	['placeNames', 'Names of my places'],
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
 * Everything is on but the coordinates. A GPX file is a record of the drive, with
 * every value stored.
 */
export function loadChoices(): ShareChoices {
	let kept: Partial<ShareChoices> = {};
	try {
		kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
	} catch {
		// Unreadable or blocked storage: the defaults.
	}
	return {
		format: FORMATS.some(([f]) => f === kept.format) ? kept.format! : 'story',
		ground: GROUNDS.some(([g]) => g === kept.ground) ? kept.ground! : 'night',
		deviceName: kept.deviceName !== false,
		placeNames: kept.placeNames !== false,
		coordinates: kept.coordinates === true,
		map: kept.map !== false,
		tab: TABS.some(([t]) => t === kept.tab) ? kept.tab! : 'picture',
		times: kept.times !== false,
		speed: kept.speed !== false,
		height: kept.height !== false,
		other: kept.other !== false,
		linkSpeed: kept.linkSpeed !== false,
		lastPosition: kept.lastPosition !== false,
		way: kept.way === true,
		placeId: typeof kept.placeId === 'number' ? kept.placeId : null
	};
}

export function saveChoices(choices: ShareChoices): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(choices));
	} catch {
		// Blocked storage: the choice holds for this sheet.
	}
}
