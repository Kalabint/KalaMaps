/** A message as its parts: the device, the event and its time always, the rest by choice. */
import { tripHref } from '$lib/utils/urlState';
import type { RuleKind, TargetKind } from '$lib/utils/messages';

export interface Message {
	/** The event's id: the same on every attempt, so a receiver can drop a repeat. */
	id: number;
	event: 'arrived' | 'left' | 'silent' | 'battery' | 'test';
	device: string;
	/** ISO time of what happened. */
	time: string;
	title: string;
	text: string;
	place?: string;
	link?: string;
	lat?: number;
	lon?: number;
	hours?: number;
	percent?: number;
}

export interface MessageSource {
	id: number;
	kind: RuleKind;
	device: string;
	serverId: string;
	deviceId: number;
	at: number;
	tz: string;
	place: string | null;
	hours: number | null;
	percent: number | null;
	withPlace: boolean;
	withLink: boolean;
	withCoords: boolean;
	origin: string | null;
	lat: number | null;
	lon: number | null;
	drive: [number, number] | null;
}

const EVENT = { arrives: 'arrived', leaves: 'left', silent: 'silent', battery: 'battery' } as const;

export function whenText(at: number, tz: string): string {
	return new Intl.DateTimeFormat('en-GB', {
		timeZone: tz,
		day: 'numeric',
		month: 'short',
		hour: '2-digit',
		minute: '2-digit'
	}).format(at);
}

export function message(s: MessageSource): Message {
	const place = s.withPlace && s.place ? s.place : undefined;
	const title = {
		arrives: `${s.device} arrived${place ? ` at ${place}` : ''}`,
		leaves: `${s.device} left${place ? ` ${place}` : ''}`,
		silent: `${s.device} has not reported`,
		battery: `${s.device}: battery below ${s.percent} %`
	}[s.kind];
	const when = whenText(s.at, s.tz);
	const m: Message = {
		id: s.id,
		event: EVENT[s.kind],
		device: s.device,
		time: new Date(s.at).toISOString(),
		title,
		text: s.kind === 'silent' ? `${title} since ${when}` : `${title}, ${when}`
	};
	if (place) m.place = place;
	if (s.kind === 'silent' && s.hours !== null) m.hours = s.hours;
	if (s.kind === 'battery' && s.percent !== null) m.percent = s.percent;
	if (s.withLink && s.origin && s.drive)
		m.link =
			s.origin +
			tripHref('/map', {
				serverId: s.serverId,
				deviceId: s.deviceId,
				from: s.drive[0],
				to: s.drive[1]
			});
	if (s.withCoords && s.lat !== null && s.lon !== null) {
		m.lat = s.lat;
		m.lon = s.lon;
	}
	return m;
}

export interface Outgoing {
	url: string;
	headers: Record<string, string>;
	body: string;
}

/** The POST a target takes: a webhook the message itself, ntfy its own publish form. */
export function outgoing(
	target: { kind: TargetKind; url: string; token: string | null },
	m: Message
): Outgoing {
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (target.token) headers.authorization = `Bearer ${target.token}`;
	if (target.kind === 'webhook') return { url: target.url, headers, body: JSON.stringify(m) };
	// ntfy's JSON publish goes to the server's root and names the topic: any name of a
	// device survives it, which a Title header would not.
	const url = new URL(target.url);
	const parts = url.pathname.replace(/\/+$/, '').split('/');
	const topic = decodeURIComponent(parts.pop() ?? '');
	url.pathname = parts.join('/') || '/';
	const where = m.lat !== undefined && m.lon !== undefined ? `\n${m.lat}, ${m.lon}` : '';
	return {
		url: url.href,
		headers,
		body: JSON.stringify({
			topic,
			title: 'KalaMaps',
			message: m.text + where,
			...(m.link ? { click: m.link } : {})
		})
	};
}
