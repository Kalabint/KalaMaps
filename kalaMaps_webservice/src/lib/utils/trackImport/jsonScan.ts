/**
 * Streams a large JSON document: the elements of the named top-level arrays (or of a
 * top-level array) are parsed and handed over one by one, so a Records.json of hundreds
 * of MB is never parsed as a whole. Every other top-level value is parsed and returned.
 */
import { CUT_OFF, ImportFileError } from './errors';

export async function scanJson(
	chunks: AsyncIterable<string>,
	streamed: readonly string[],
	onItem: (key: string | null, item: unknown) => void
): Promise<Record<string, unknown>> {
	const rest: Record<string, unknown> = {};
	/** Open brackets. */
	let depth = 0;
	let top: '{' | '[' | null = null;
	let inString = false;
	let escaped = false;
	let done = false;
	let key: string | null = null;
	/** The depth whose values are being captured: 1 in the top level, 2 inside a streamed array. */
	let level = 1;
	/** The pieces of the value (or key) being read; null: nothing is captured. */
	let parts: string[] | null = null;
	let expectKey = false;

	const parse = (text: string): unknown => {
		try {
			return JSON.parse(text);
		} catch {
			throw new ImportFileError(CUT_OFF);
		}
	};

	for await (const chunk of chunks) {
		/** Where the capture starts in this chunk. */
		let from = 0;
		const take = (to: number): string => {
			const text = (parts as string[]).join('') + chunk.slice(from, to);
			parts = null;
			return text;
		};
		const begin = (at: number) => {
			parts = [];
			from = at;
		};
		const endValue = (at: number) => {
			if (parts === null) return;
			const text = take(at);
			if (!text.trim()) return;
			const value = parse(text);
			if (level === 2) onItem(key, value);
			else if (top === '[') onItem(null, value);
			else if (key !== null) rest[key] = value;
		};

		const structural = /["{}[\],:]/g;
		let i = 0;
		while (i < chunk.length) {
			if (inString) {
				if (escaped) {
					escaped = false;
					i++;
					continue;
				}
				const quote = chunk.indexOf('"', i);
				const stop = quote < 0 ? chunk.length : quote;
				let slashes = 0;
				while (stop - slashes - 1 >= i && chunk[stop - slashes - 1] === '\\') slashes++;
				if (quote < 0) {
					escaped = slashes % 2 === 1;
					break;
				}
				i = quote + 1;
				if (slashes % 2 === 0) {
					inString = false;
					if (expectKey && depth === 1 && parts !== null) {
						key = String(parse(take(i)));
						expectKey = false;
					}
				}
				continue;
			}
			structural.lastIndex = i;
			const m = structural.exec(chunk);
			if (!m) break;
			const c = m[0];
			const at = m.index;
			i = at + 1;
			if (done) throw new ImportFileError(CUT_OFF);
			if (top === null) {
				if (c !== '{' && c !== '[') throw new ImportFileError(CUT_OFF);
				top = c;
				depth = 1;
				if (c === '{') expectKey = true;
				else begin(i);
				continue;
			}
			if (c === '"') {
				inString = true;
				if (expectKey && depth === 1) begin(at);
			} else if (c === '{' || c === '[') {
				if (
					c === '[' &&
					depth === 1 &&
					top === '{' &&
					key !== null &&
					streamed.includes(key) &&
					parts !== null &&
					!((parts as string[]).join('') + chunk.slice(from, at)).trim()
				) {
					level = 2;
					begin(i);
				}
				depth++;
			} else if (c === '}' || c === ']') {
				if (depth === level) {
					endValue(at);
					if (level === 2) {
						level = 1;
						key = null;
					} else done = true;
				}
				depth--;
			} else if (c === ',' && depth === level) {
				endValue(at);
				if (level === 1 && top === '{') {
					expectKey = true;
					key = null;
				} else begin(i);
			} else if (c === ':' && depth === 1 && top === '{') {
				begin(i);
			}
		}
		if (parts !== null) (parts as string[]).push(chunk.slice(from));
	}
	if (!done || depth !== 0 || inString) throw new ImportFileError(CUT_OFF);
	return rest;
}
