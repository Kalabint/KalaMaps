/** Message rules and targets as the browser and the server both read them. */

export const RULE_KINDS = ['arrives', 'leaves', 'silent', 'battery'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const TARGET_KINDS = ['webhook', 'ntfy'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export const HOURS_MIN = 1;
export const HOURS_MAX = 168;
export const HOURS_DEFAULT = 6;
export const PERCENT_MIN = 5;
export const PERCENT_MAX = 95;
export const PERCENT_DEFAULT = 20;

/** What of a message is its maker's choice; all off until switched on. */
export const EXTRAS = ['withPlace', 'withLink', 'withCoords'] as const;
export type Extra = (typeof EXTRAS)[number];

export interface RuleView {
	id: number;
	serverId: string;
	deviceId: number;
	device: string;
	kind: RuleKind;
	placeId: number | null;
	place: string | null;
	hours: number | null;
	percent: number | null;
	targetId: number;
	target: string;
	withPlace: boolean;
	withLink: boolean;
	withCoords: boolean;
	enabled: boolean;
	/** False while the account may not see the device, or the device is disabled. */
	active: boolean;
	/** The device's own rhythm is not known yet (a silence rule). */
	learning: boolean;
	lastSentAt: string | null;
	/** The newest event where it was not sent: why. */
	problem: string | null;
}

export interface TargetView {
	id: number;
	name: string;
}

export interface AdminTarget extends TargetView {
	kind: TargetKind;
	url: string;
	hasToken: boolean;
	rules: number;
}

/** "Van arrives at Home" */
export function ruleText(
	r: Pick<RuleView, 'device' | 'kind' | 'place' | 'hours' | 'percent'>
): string {
	if (r.kind === 'arrives') return `${r.device} arrives at ${r.place}`;
	if (r.kind === 'leaves') return `${r.device} leaves ${r.place}`;
	if (r.kind === 'silent') return `${r.device} silent for ${r.hours} h`;
	return `${r.device} battery below ${r.percent} %`;
}

export interface RuleInput {
	serverId: string;
	deviceId: number;
	kind: RuleKind;
	placeId: number | null;
	hours: number | null;
	percent: number | null;
	targetId: number;
	tz: string;
}

export type RulePatch = Partial<Record<Extra | 'enabled', boolean>> & {
	targetId?: number;
	hours?: number;
	percent?: number;
};

const obj = (b: unknown) =>
	b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
const int = (v: unknown, lo: number, hi: number): number | null =>
	Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : null;
const ID_MAX = Number.MAX_SAFE_INTEGER;

function zone(v: unknown): string {
	if (typeof v !== 'string') return 'UTC';
	try {
		return new Intl.DateTimeFormat('en-GB', { timeZone: v }).resolvedOptions().timeZone;
	} catch {
		return 'UTC';
	}
}

/** A request body as a new rule, or what is wrong with it. */
export function parseRuleInput(body: unknown): RuleInput | string {
	const b = obj(body);
	if (!b) return 'Body must be a JSON object';
	const kind = b.kind as RuleKind;
	if (!RULE_KINDS.includes(kind)) return `kind must be one of ${RULE_KINDS.join(', ')}`;
	const deviceId = int(b.deviceId, 0, ID_MAX);
	if (typeof b.serverId !== 'string' || !b.serverId || deviceId === null)
		return 'serverId and deviceId name the device';
	const targetId = int(b.targetId, 1, ID_MAX);
	if (targetId === null) return 'targetId is missing';
	const placed = kind === 'arrives' || kind === 'leaves';
	const placeId = placed ? int(b.placeId, 1, ID_MAX) : null;
	if (placed && placeId === null) return 'placeId is missing';
	const hours = kind === 'silent' ? int(b.hours ?? HOURS_DEFAULT, HOURS_MIN, HOURS_MAX) : null;
	if (kind === 'silent' && hours === null) return `hours must be ${HOURS_MIN} to ${HOURS_MAX}`;
	const percent =
		kind === 'battery' ? int(b.percent ?? PERCENT_DEFAULT, PERCENT_MIN, PERCENT_MAX) : null;
	if (kind === 'battery' && percent === null)
		return `percent must be ${PERCENT_MIN} to ${PERCENT_MAX}`;
	return {
		serverId: b.serverId,
		deviceId,
		kind,
		placeId,
		hours,
		percent,
		targetId,
		tz: zone(b.tz)
	};
}

export function parseRulePatch(body: unknown): RulePatch | string {
	const b = obj(body);
	if (!b) return 'Body must be a JSON object';
	const out: RulePatch = {};
	for (const key of [...EXTRAS, 'enabled'] as const) {
		if (b[key] === undefined) continue;
		if (typeof b[key] !== 'boolean') return `${key} must be true or false`;
		out[key] = b[key] as boolean;
	}
	const numbers = [
		['targetId', 1, ID_MAX],
		['hours', HOURS_MIN, HOURS_MAX],
		['percent', PERCENT_MIN, PERCENT_MAX]
	] as const;
	for (const [key, lo, hi] of numbers) {
		if (b[key] === undefined) continue;
		const v = int(b[key], lo, hi);
		if (v === null) return `${key} is out of range`;
		out[key] = v;
	}
	return Object.keys(out).length ? out : 'Nothing to change';
}

export interface TargetInput {
	name: string;
	kind: TargetKind;
	url: string;
	/** Empty or absent keeps the stored one. */
	token: string | null;
}

export function parseTargetInput(body: unknown): TargetInput | string {
	const b = obj(body);
	if (!b) return 'Body must be a JSON object';
	const name = typeof b.name === 'string' ? b.name.trim() : '';
	if (!name || [...name].length > 40) return 'name must be 1 to 40 characters';
	const kind = b.kind as TargetKind;
	if (!TARGET_KINDS.includes(kind)) return `kind must be one of ${TARGET_KINDS.join(', ')}`;
	let url: URL;
	try {
		url = new URL(String(b.url ?? '').trim());
	} catch {
		return 'The address is not a URL';
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		return 'The address must start with http:// or https://';
	if (url.username || url.password) return 'Put the token in its own field, not in the address';
	if (kind === 'ntfy' && !url.pathname.replace(/\/+$/, ''))
		return 'The ntfy address ends with the topic, such as https://ntfy.sh/my-topic';
	const token = typeof b.token === 'string' && b.token.trim() ? b.token.trim() : null;
	if (token && !/^[\x21-\x7e]+$/.test(token)) return 'The token holds characters no header can';
	return { name, kind, url: url.href, token };
}
