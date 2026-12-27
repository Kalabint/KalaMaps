/**
 * A small streaming XML scanner for GPX: the browser's DOMParser is not available in a
 * worker and would hold a 100 MB file as one tree. No DTD and no entities of the file's
 * own: a DOCTYPE is refused, so nothing can be expanded.
 */
import { CUT_OFF, ImportFileError } from './errors';

export interface XmlHandlers {
	open(name: string, attrs: Record<string, string>): void;
	close(name: string): void;
	text(text: string): void;
}

/** A tag, comment or text run longer than this is not GPX. */
const MAX_TOKEN = 8 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
	if (!s.includes('&')) return s;
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e: string) => {
		if (e[0] !== '#') return ENTITIES[e] ?? all;
		const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
		return code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});
}

const local = (name: string): string => name.slice(name.indexOf(':') + 1);

/** The index of the '>' closing the tag that starts at `from`, outside quotes; -1: not there yet. */
function tagEnd(s: string, from: number): number {
	const re = /[>"']/g;
	re.lastIndex = from;
	for (let m = re.exec(s); m; m = re.exec(s)) {
		if (m[0] === '>') return m.index;
		const end = s.indexOf(m[0], m.index + 1);
		if (end < 0) return -1;
		re.lastIndex = end + 1;
	}
	return -1;
}

export async function scanXml(chunks: AsyncIterable<string>, h: XmlHandlers): Promise<void> {
	let buf = '';
	const stack: string[] = [];
	let closedRoot = false;

	const openTag = (body: string) => {
		const selfClosing = body.endsWith('/');
		if (selfClosing) body = body.slice(0, -1);
		const space = body.search(/\s/);
		const name = space < 0 ? body : body.slice(0, space);
		if (!name || name.includes('<') || closedRoot) throw new ImportFileError(CUT_OFF);
		const attrs: Record<string, string> = {};
		if (space >= 0)
			for (const m of body.slice(space).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
				attrs[local(m[1])] = decode(m[2] ?? m[3]);
		stack.push(name);
		h.open(local(name), attrs);
		if (selfClosing) closeTag(name);
	};
	const closeTag = (name: string) => {
		if (stack.pop() !== name) throw new ImportFileError(CUT_OFF);
		if (!stack.length) closedRoot = true;
		h.close(local(name));
	};

	/** Consumes every complete token in buf. */
	const drain = () => {
		let pos = 0;
		while (pos < buf.length) {
			const lt = buf.indexOf('<', pos);
			if (lt < 0) break;
			if (lt > pos && stack.length) h.text(decode(buf.slice(pos, lt)));
			pos = lt;
			const skip = (start: string, end: string): number | null => {
				const at = buf.indexOf(end, pos + start.length);
				return at < 0 ? null : at + end.length;
			};
			if (buf.startsWith('<!--', pos)) {
				const next = skip('<!--', '-->');
				if (next === null) break;
				pos = next;
			} else if (buf.startsWith('<![CDATA[', pos)) {
				const next = skip('<![CDATA[', ']]>');
				if (next === null) break;
				h.text(buf.slice(pos + 9, next - 3));
				pos = next;
			} else if (buf.startsWith('<?', pos)) {
				const next = skip('<?', '?>');
				if (next === null) break;
				pos = next;
			} else if (buf.startsWith('<!', pos)) {
				// "<!-" or "<![CD" may still become a comment or CDATA with the next chunk
				if (buf.length - pos < 9) break;
				throw new ImportFileError('The file declares a DOCTYPE or entities, which are refused.');
			} else {
				const end = tagEnd(buf, pos + 1);
				if (end < 0) break;
				const body = buf.slice(pos + 1, end).trimEnd();
				if (body.startsWith('/')) closeTag(body.slice(1).trim());
				else openTag(body);
				pos = end + 1;
			}
		}
		buf = buf.slice(pos);
		if (buf.length > MAX_TOKEN) throw new ImportFileError(CUT_OFF);
	};

	for await (const chunk of chunks) {
		buf += chunk;
		drain();
	}
	if (stack.length || !closedRoot || buf.trim()) throw new ImportFileError(CUT_OFF);
}
