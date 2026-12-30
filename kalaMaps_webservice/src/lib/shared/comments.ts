/**
 * Comments on the app's pages: what the browser sends and the server accepts
 * (lib/comments, /api/comments). The body is multipart: `meta` (JSON) and, when
 * the screen could be drawn, `shot` (the picture).
 */

/** A point of the paint, as fractions of the picture. */
export type Point = [number, number];

export interface LogEntry {
	at: string;
	kind: 'error' | 'warn' | 'request';
	text: string;
}

export interface CommentMeta {
	text: string;
	strokes: Point[][];
	/** Path and query of the page. */
	page: string;
	version: string;
	view: { w: number; h: number; dpr: number };
	theme: 'dark' | 'bright';
	log: LogEntry[];
	/** The picture's size in its own pixels; null without one. */
	shot: { w: number; h: number } | null;
}

export interface CommentRow {
	id: number;
	at: string;
	user: string;
	text: string;
	strokes: Point[][];
	page: string;
	version: string;
	view: { w: number; h: number; dpr: number };
	browser: string;
	theme: string;
	log: LogEntry[];
	shot: { w: number; h: number } | null;
	state: 'open' | 'done';
	answer: string;
}

export const TEXT_MAX = 2000;
export const LOG_MAX = 20;
export const LOG_TEXT_MAX = 500;
// adapter-node takes 512 KB a request: the picture, the paint and the rest
// together have to stay below it.
export const SHOT_MAX_BYTES = 440_000;
export const STROKES_MAX_CHARS = 40_000;
/** Points closer than this to the last one are left out. */
export const POINT_GAP_PX = 3;

const part = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;

/** A position on the screen as fractions of the box of the picture. */
export function fraction(
	x: number,
	y: number,
	box: { left: number; top: number; width: number; height: number }
): Point {
	return [part((x - box.left) / box.width), part((y - box.top) / box.height)];
}

/** Whether `next` is far enough from `last` on a picture shown `w` by `h` px. */
export function farEnough(last: Point, next: Point, w: number, h: number): boolean {
	return Math.hypot((next[0] - last[0]) * w, (next[1] - last[1]) * h) >= POINT_GAP_PX;
}

/** The SVG path of a line in a 0..1 view box; a single point is a dot. */
export const strokePath = (line: Point[]) => `M${line[0]}h0L${line.join(' ')}`;

const SECRET_PARAM =
	/([?&#](?:[\w-]*(?:token|key|secret|password|passwd|auth|session|signature)[\w-]*|code|state|sig|pw)=)[^&#\s'"]*/gi;

/**
 * Addresses and messages without what opens something: share tokens, access
 * keys, the user and password of a URL, query values with a telling name,
 * bearer headers and JSON web tokens.
 */
export function scrub(text: string): string {
	return text
		.replace(/(\/(?:tripshare|share-tokens)\/)[^/?#\s'"]+/g, '$1<token>')
		.replace(/kmk_[\w-]+/g, 'kmk_<key>')
		.replace(/(\b[a-z][\w+.-]*:\/\/)[^/\s'"@]+@/gi, '$1')
		.replace(SECRET_PARAM, '$1<hidden>')
		.replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer <hidden>')
		.replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<token>');
}

const META_KEYS = 'log,page,shot,strokes,text,theme,version,view';
const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
const side = (v: unknown) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 10000;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const keys = (v: unknown) =>
	v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().join() : '';
const stroke = (s: unknown) =>
	Array.isArray(s) &&
	s.length > 0 &&
	s.every((p) => Array.isArray(p) && p.length === 2 && p.every(unit));
const entry = (e: unknown) => {
	if (keys(e) !== 'at,kind,text') return false;
	const { at, kind, text } = e as LogEntry;
	return str(at, 30) && ['error', 'warn', 'request'].includes(kind) && str(text, LOG_TEXT_MAX);
};

/** The comment as it is kept, or nothing where it is not one. */
export function checkComment(body: string): CommentMeta | undefined {
	let c;
	try {
		c = JSON.parse(body);
	} catch {
		return;
	}
	if (keys(c) !== META_KEYS) return;
	const { text, strokes, page, version, view, theme, log, shot } = c;
	if (!str(text, TEXT_MAX)) return;
	if (!Array.isArray(strokes) || !strokes.every(stroke)) return;
	if (JSON.stringify(strokes).length > STROKES_MAX_CHARS) return;
	if (!text.trim() && !strokes.length) return;
	if (!str(page, 2000) || !/^\/(?!\/)/.test(page)) return;
	if (!str(version, 100) || (theme !== 'dark' && theme !== 'bright')) return;
	if (keys(view) !== 'dpr,h,w' || !side(view.w) || !side(view.h)) return;
	if (typeof view.dpr !== 'number' || !(view.dpr > 0 && view.dpr <= 10)) return;
	if (!Array.isArray(log) || log.length > LOG_MAX || !log.every(entry)) return;
	if (shot !== null && (keys(shot) !== 'h,w' || !side(shot.w) || !side(shot.h))) return;
	return {
		text,
		strokes,
		page: scrub(page),
		version,
		view,
		theme,
		log: (log as LogEntry[]).map((e) => ({ ...e, text: scrub(e.text) })),
		shot
	};
}

/** The picture's type by its first bytes, or nothing where it is neither. */
export function imageType(bytes: Uint8Array): 'image/webp' | 'image/jpeg' | undefined {
	const at = (i: number, s: string) => [...s].every((c, k) => bytes[i + k] === c.charCodeAt(0));
	if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
}
