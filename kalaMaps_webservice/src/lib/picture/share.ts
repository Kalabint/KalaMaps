/** Handing the finished file over: the system's share sheet, or a download. */
import { isoLocal } from '$lib/utils/dateLabels';
import type { PictureFormat } from './model';

/** Letters and digits of any script; the rest, which a file system may refuse, joins them. */
const safe = (name: string) =>
	[...name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')]
		.slice(0, 40)
		.join('')
		.replace(/^-+|-+$/g, '');

/** The day, the names that are on the picture, the format. */
export function pictureFileName(
	from: number,
	format: PictureFormat,
	names: string[] = [],
	extension = 'png'
): string {
	const parts = [isoLocal(new Date(from)), ...names.map(safe).filter(Boolean), format];
	return `kalamaps-drive-${parts.join('-')}.${extension}`;
}

/** The day and, if the file says it, the device. */
export function gpxFileName(from: number, names: string[] = []): string {
	const parts = [isoLocal(new Date(from)), ...names.map(safe).filter(Boolean)];
	return `kalamaps-drive-${parts.join('-')}.gpx`;
}

/** The period, the names that are on the picture, the format. */
export function reviewFileName(
	period: string,
	format: PictureFormat,
	names: string[] = []
): string {
	const parts = [period, ...names.map(safe).filter(Boolean), format];
	return `kalamaps-review-${parts.join('-')}.png`;
}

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
