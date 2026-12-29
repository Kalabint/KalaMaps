/** Handing the finished file over: the system's share sheet, or a download. */
import { isoLocal } from '$lib/utils/dateLabels';
import type { PictureFormat } from './model';

/** Letters and digits of any script; the rest, which a file system may refuse, joins them. */
const safe = (name: string) =>
	[...name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')]
		.slice(0, 40)
		.join('')
		.replace(/^-+|-+$/g, '');

/**
 * The device's name leads where the file says it: "Van 2026-11-14-story.png".
 * `names` starts with it, empty where it is switched off.
 */
function fileName(kind: 'drive' | 'review', names: string[], rest: string[], extension: string) {
	const [device = '', ...places] = names.map(safe);
	const lead = device ? `${device} ` : `kalamaps-${kind}-`;
	const [first, ...more] = rest;
	return `${lead}${[first, ...places.filter(Boolean), ...more].join('-')}.${extension}`;
}

/** The day, the places, the format. */
export const pictureFileName = (
	from: number,
	format: PictureFormat,
	names: string[] = [],
	extension = 'png'
): string => fileName('drive', names, [isoLocal(new Date(from)), format], extension);

export const gpxFileName = (from: number, names: string[] = []): string =>
	fileName('drive', names, [isoLocal(new Date(from))], 'gpx');

export const reviewFileName = (
	period: string,
	format: PictureFormat,
	names: string[] = [],
	extension = 'png'
): string => fileName('review', names, [period, format], extension);

export function canShareFile(file: File): boolean {
	return typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [file] });
}

export function saveFile(file: File): void {
	const url = URL.createObjectURL(file);
	const a = document.createElement('a');
	a.href = url;
	a.download = file.name;
	a.click();
	// The click only starts the download: the URL has to outlive this task.
	setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Shares the file; a share the browser refuses becomes a download. Closing it is neither. */
export async function shareFile(file: File): Promise<void> {
	try {
		await navigator.share({ files: [file] });
	} catch (e) {
		if (!(e instanceof Error && e.name === 'AbortError')) saveFile(file);
	}
}
