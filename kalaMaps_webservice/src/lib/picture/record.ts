/**
 * A canvas recorded as a video file by the browser's MediaRecorder, in real time:
 * no package and no server, at the price of waiting as long as the video plays.
 */
import { VIDEO_S } from './timeline';

/** MP4 with H.264 first: what messengers take. */
const TYPES = [
	'video/mp4;codecs=avc1.640028',
	'video/mp4;codecs=avc1.4d0028',
	'video/mp4;codecs=avc1.42e028',
	'video/mp4;codecs=avc1',
	'video/webm;codecs=vp9',
	'video/webm;codecs=vp8',
	'video/webm'
];
const FPS = 30;
/** 12 s at this rate stay under 10 MB. */
const BITS_PER_S = 5_000_000;
/** A longer wait between two frames is a hole in the video. */
const STALL_MS = 1000;

export function videoType(isSupported: (type: string) => boolean): string | null {
	return TYPES.find((t) => isSupported(t)) ?? null;
}

/** The file's type and ending, without the codec. */
export function containerOf(type: string): { type: string; extension: 'mp4' | 'webm' } {
	return type.startsWith('video/mp4')
		? { type: 'video/mp4', extension: 'mp4' }
		: { type: 'video/webm', extension: 'webm' };
}

/** The type this browser records; null where it cannot make a video. */
export function recordableType(): string | null {
	if (typeof MediaRecorder !== 'function') return null;
	if (typeof HTMLCanvasElement.prototype.captureStream !== 'function') return null;
	return videoType((t) => MediaRecorder.isTypeSupported(t));
}

/**
 * Records `paint` on `canvas` for the video's length. null when the frames could
 * not be kept up (a stall, the page gone to the background) or on abort: a video
 * with a hole is no video.
 */
export function recordVideo(
	canvas: HTMLCanvasElement,
	paint: (seconds: number) => void,
	mimeType: string,
	signal: AbortSignal,
	onProgress: (share: number) => void
): Promise<Blob | null> {
	return new Promise((resolve, reject) => {
		if (signal.aborted || document.visibilityState === 'hidden') return resolve(null);
		paint(0);
		const stream = canvas.captureStream(FPS);
		const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BITS_PER_S });
		const chunks: Blob[] = [];
		let frame = 0;
		let whole = false;
		const release = () => {
			cancelAnimationFrame(frame);
			signal.removeEventListener('abort', stop);
			document.removeEventListener('visibilitychange', onVisibility);
			for (const track of stream.getTracks()) track.stop();
		};
		const stop = () => {
			cancelAnimationFrame(frame);
			if (recorder.state !== 'inactive') recorder.stop();
		};
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') stop();
		};
		recorder.ondataavailable = (e) => chunks.push(e.data);
		recorder.onerror = () => {
			release();
			reject(new Error('recording failed'));
		};
		recorder.onstop = () => {
			release();
			resolve(
				whole && !signal.aborted ? new Blob(chunks, { type: containerOf(mimeType).type }) : null
			);
		};
		signal.addEventListener('abort', stop);
		document.addEventListener('visibilitychange', onVisibility);

		let start = 0;
		let previous = 0;
		let painted = 0;
		const tick = (time: number) => {
			if (!start) start = previous = painted = time;
			if (time - previous > STALL_MS) return stop();
			previous = time;
			const seconds = (time - start) / 1000;
			if (seconds >= VIDEO_S) {
				whole = true;
				return stop();
			}
			// A little under a frame's time, or a 60 Hz screen's jitter drops to 20 a second.
			if (time - painted >= 1000 / FPS - 4) {
				painted = time;
				// Painted also while the picture stands: an untouched canvas gives no frames.
				paint(seconds);
				onProgress(seconds / VIDEO_S);
			}
			frame = requestAnimationFrame(tick);
		};
		recorder.start();
		frame = requestAnimationFrame(tick);
	});
}
