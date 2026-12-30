/**
 * The screen as a picture, drawn from the document: the app runs on plain http
 * too, where the browser gives no screen capture.
 */
import { liveMaps } from '$lib/utils/mapRegistry';
import { SHOT_MAX_BYTES } from '$lib/shared/comments';

export interface Shot {
	blob: Blob;
	w: number;
	h: number;
}

/** Elements of the comments themselves, left out of the picture. */
export const OWN = 'data-km-comments';

const QUALITIES = [0.85, 0.7, 0.55, 0.4];
const SIZES = [1, 0.8, 0.64, 0.5, 0.4];

/** The first encoding below `max` bytes: quality goes down in steps, then size. */
export async function fitShot<T extends { size: number }>(
	encode: (size: number, quality: number) => Promise<T | null>,
	max = SHOT_MAX_BYTES
): Promise<{ blob: T; size: number } | null> {
	for (const size of SIZES)
		for (const quality of QUALITIES) {
			const blob = await encode(size, quality);
			if (blob && blob.size <= max) return { blob, size };
		}
	return null;
}

function copyOf(canvas: HTMLCanvasElement, scale: number): string {
	const out = document.createElement('canvas');
	const box = canvas.getBoundingClientRect();
	out.width = Math.max(1, Math.round(box.width * scale));
	out.height = Math.max(1, Math.round(box.height * scale));
	const ctx = out.getContext('2d');
	if (!ctx) throw new Error('no 2d context');
	ctx.drawImage(canvas, 0, 0, out.width, out.height);
	return out.toDataURL();
}

/**
 * Every canvas as it looks, by element. A map's WebGL buffer is empty once the
 * frame is shown, so it is redrawn and copied within its own render event.
 */
async function canvasCopies(scale: number): Promise<Map<HTMLCanvasElement, string>> {
	const copies = new Map<HTMLCanvasElement, string>();
	await Promise.all(
		[...liveMaps].map(
			(map) =>
				new Promise<void>((resolve, reject) => {
					const canvas = map.getCanvas();
					if (!canvas.isConnected || !canvas.getBoundingClientRect().width) return resolve();
					const copy = () => {
						clearTimeout(late);
						try {
							copies.set(canvas, copyOf(canvas, scale));
							resolve();
						} catch (e) {
							reject(e);
						}
					};
					const late = setTimeout(() => {
						map.off('render', copy);
						reject(new Error('the map drew no frame'));
					}, 2000);
					map.once('render', copy);
					map.triggerRepaint();
				})
		)
	);
	for (const canvas of document.querySelectorAll('canvas')) {
		if (copies.has(canvas) || !canvas.width || !canvas.height) continue;
		if (canvas.getBoundingClientRect().width) copies.set(canvas, copyOf(canvas, scale));
	}
	return copies;
}

/**
 * A scroll box whose bar takes no room (a phone's, an overlaid one) is drawn
 * with a classic bar over its content: its copy gets none. Returns the undo.
 */
export function hideOverlaidBars(): () => void {
	const boxes: { el: HTMLElement; was: string }[] = [];
	for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
		const s = getComputedStyle(el);
		if (!/auto|scroll/.test(s.overflowX + s.overflowY)) continue;
		const border = (a: string, b: string) => (parseFloat(a) || 0) + (parseFloat(b) || 0);
		const wide = el.offsetWidth - el.clientWidth - border(s.borderLeftWidth, s.borderRightWidth);
		const high = el.offsetHeight - el.clientHeight - border(s.borderTopWidth, s.borderBottomWidth);
		if (wide < 1 && high < 1) boxes.push({ el, was: el.style.scrollbarWidth });
	}
	for (const { el } of boxes) el.style.scrollbarWidth = 'none';
	return () => boxes.forEach(({ el, was }) => (el.style.scrollbarWidth = was));
}

/** A cloned select shows its markup's choice: give it the one on the screen. */
export function keepSelected(live: ParentNode, copy: ParentNode): void {
	const copies = copy.querySelectorAll('select');
	live.querySelectorAll('select').forEach((select, i) => {
		copies[i]?.querySelectorAll('option').forEach((option, k) => {
			option.toggleAttribute('selected', !!select.options[k]?.selected);
		});
	});
}

/** The viewport as it is, at most 1.5 picture pixels per CSS pixel. Throws where it cannot. */
export async function capture(): Promise<Shot> {
	const { domToCanvas } = await import('$lib/vendor/modern-screenshot');
	const scale = Math.min(window.devicePixelRatio || 1, 1.5);
	const copies = await canvasCopies(scale);
	// The library reads a canvas through toDataURL: each gets its copy for the run.
	for (const [canvas, url] of copies) canvas.toDataURL = () => url;
	const showBars = hideOverlaidBars();
	let full: HTMLCanvasElement;
	try {
		full = await domToCanvas(document.body, {
			width: window.innerWidth,
			height: window.innerHeight,
			scale,
			backgroundColor: getComputedStyle(document.body).backgroundColor,
			// The copy of <body> would get the browser's own margin inside the picture.
			style: { margin: '0' },
			features: { restoreScrollPosition: true },
			filter: (node) => !(node instanceof Element && node.hasAttribute(OWN)),
			timeout: 5000,
			onCloneNode: (copy) => keepSelected(document.body, copy as Element)
		});
	} finally {
		showBars();
		for (const canvas of copies.keys()) delete (canvas as Partial<HTMLCanvasElement>).toDataURL;
	}

	let last = full;
	const encode = (size: number, quality: number) => {
		const w = Math.round(full.width * size);
		if (last.width !== w) {
			last = document.createElement('canvas');
			last.width = w;
			last.height = Math.round(full.height * size);
			last.getContext('2d')!.drawImage(full, 0, 0, last.width, last.height);
		}
		const as = (type: string) =>
			new Promise<Blob | null>((resolve) => last.toBlob(resolve, type, quality));
		// A browser that cannot write WebP answers with a PNG.
		return as('image/webp').then((b) => (b?.type === 'image/webp' ? b : as('image/jpeg')));
	};
	const fit = await fitShot(encode);
	if (!fit) throw new Error('the picture does not fit');
	return { blob: fit.blob, w: last.width, h: last.height };
}
