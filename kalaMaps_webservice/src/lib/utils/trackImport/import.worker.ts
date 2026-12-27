/**
 * Reads the chosen files off the main thread and keeps the fixes; the page asks for them
 * batch by batch while it uploads.
 */
import type { ImportRow } from '$lib/shared/trackImport';
import { assemble, type Summary, type Track } from './assemble';
import { fileText } from './parse';

export type ToWorker = { type: 'read'; files: File[] } | { type: 'batch'; from: number };
export type FromWorker =
	| { type: 'reading'; name: string; done: number; total: number }
	| { type: 'summary'; summary: Summary }
	| { type: 'batch'; from: number; rows: ImportRow[] }
	| { type: 'failed'; message: string };

const post = (m: FromWorker) => postMessage(m);
let track: Track | null = null;

onmessage = async (e: MessageEvent<ToWorker>) => {
	const m = e.data;
	try {
		if (m.type === 'batch') {
			post({ type: 'batch', from: m.from, rows: track?.batch(m.from) ?? [] });
			return;
		}
		const total = m.files.reduce((s, f) => s + f.size, 0);
		let before = 0;
		let told = 0;
		track = await assemble(
			m.files.map((file) => {
				const start = before;
				before += file.size;
				return {
					name: file.name,
					chunks: () =>
						fileText(file.stream(), (read) => {
							const done = start + read;
							if (done - told < total / 100) return;
							told = done;
							post({ type: 'reading', name: file.name, done, total });
						})
				};
			})
		);
		post({ type: 'summary', summary: track.summary });
	} catch (err) {
		post({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
	}
};
