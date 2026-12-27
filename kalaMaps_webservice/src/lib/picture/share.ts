/** Handing the finished picture over: the system's share sheet, or a download. */
import { isoLocal } from '$lib/utils/dateLabels';
import type { PictureFormat } from './model';

/** The day and the format only: no device, place or coordinate travels in the name. */
export function pictureFileName(from: number, format: PictureFormat): string {
	return `kalamaps-drive-${isoLocal(new Date(from))}-${format}.png`;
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
