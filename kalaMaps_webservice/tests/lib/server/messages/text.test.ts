import { describe, expect, it } from 'vitest';
import { message, outgoing, type MessageSource } from '$lib/server/messages/text';
import { parseRuleInput, parseTargetInput } from '$lib/utils/messages';

const source: MessageSource = {
	id: 7,
	kind: 'arrives',
	device: 'Van',
	serverId: 'a',
	deviceId: 2,
	at: Date.parse('2026-01-05T16:02:00Z'),
	tz: 'Europe/Zurich',
	place: 'Depot',
	hours: null,
	percent: null,
	withPlace: false,
	withLink: false,
	withCoords: false,
	origin: 'http://km.example',
	lat: 10,
	lon: 20,
	drive: [Date.parse('2026-01-05T15:00:00Z'), Date.parse('2026-01-05T16:02:00Z')]
};

describe('what a message says', () => {
	it('holds only the device, the event and its time unless more is switched on', () => {
		const m = message(source);
		expect(m.text).toBe('Van arrived, 5 Jan, 17:02');
		expect(JSON.stringify(m)).not.toMatch(/Depot|km\.example|"lat"|"lon"/);
	});

	it('adds the place, the drive link and the coordinates one by one', () => {
		const m = message({ ...source, withPlace: true, withLink: true, withCoords: true });
		expect(m.text).toBe('Van arrived at Depot, 5 Jan, 17:02');
		expect(m.link).toBe(
			'http://km.example/map?device=a%3A2&from=2026-01-05T15%3A00%3A00.000Z&to=2026-01-05T16%3A02%3A00.000Z'
		);
		expect([m.lat, m.lon]).toEqual([10, 20]);
	});

	it('goes to ntfy as a publish to the server root, to a webhook as it is', () => {
		const m = message({ ...source, device: 'Ünit ä' });
		const n = outgoing({ kind: 'ntfy', url: 'http://ntfy.example/sub/topic', token: 'tk' }, m);
		expect(n.url).toBe('http://ntfy.example/sub');
		expect(n.headers.authorization).toBe('Bearer tk');
		expect(JSON.parse(n.body)).toMatchObject({ topic: 'topic', message: m.text });
		const w = outgoing({ kind: 'webhook', url: 'http://hook.example/x', token: null }, m);
		expect(w.headers.authorization).toBeUndefined();
		expect(JSON.parse(w.body)).toEqual(m);
	});
});

describe('input', () => {
	it('refuses targets that are not plain http addresses', () => {
		const t = (url: string, kind = 'webhook') => parseTargetInput({ name: 'n', kind, url });
		for (const url of ['file:///etc/passwd', 'http://user:pw@x.example/', 'x.example'])
			expect(typeof t(url)).toBe('string');
		expect(typeof t('https://ntfy.example/', 'ntfy')).toBe('string');
		expect(typeof t('https://ntfy.example/topic', 'ntfy')).toBe('object');
	});

	it('takes the fields each kind of rule needs', () => {
		const base = { serverId: 'a', deviceId: 1, targetId: 1 };
		expect(parseRuleInput({ ...base, kind: 'arrives' })).toBe('placeId is missing');
		expect(parseRuleInput({ ...base, kind: 'silent' })).toMatchObject({ hours: 6, placeId: null });
		expect(parseRuleInput({ ...base, kind: 'battery', percent: 1 })).toMatch(/percent/);
	});
});
