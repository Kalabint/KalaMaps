import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { DEFAULT_QR_PARAMS, qrQuery, validateQrParams } from '../../../src/lib/shared/phoneQr';
import { getSettingSchema, validateSettingValue } from '../../../src/lib/server/config/keys';
import { setSetting } from '../../../src/lib/server/settings';

describe('validateQrParams', () => {
	it('takes the defaults and every key', () => {
		expect(validateQrParams(DEFAULT_QR_PARAMS)).toBeNull();
		expect(
			validateQrParams({
				accuracy: 'low',
				distance: 0,
				interval: 0,
				angle: 360,
				heartbeat: 0,
				wakelock: false,
				stop_detection: true,
				buffer: false,
				prefer_platform_providers: true
			})
		).toBeNull();
	});

	it('requires the seven keys; only buffer and prefer_platform_providers may be left out', () => {
		expect(validateQrParams({ interval: 30 })).toBe('accuracy is required');
		expect(validateQrParams({})).toBe('accuracy is required');
		const { wakelock: _w, ...noWakelock } = DEFAULT_QR_PARAMS;
		expect(validateQrParams(noWakelock)).toBe('wakelock is required');
		const { stop_detection: _s, ...noStop } = DEFAULT_QR_PARAMS;
		expect(validateQrParams(noStop)).toBe('stop_detection is required');
		expect(validateQrParams({ ...DEFAULT_QR_PARAMS, buffer: true })).toBeNull();
	});

	it('refuses an accuracy the client does not know', () => {
		expect(validateQrParams({ accuracy: 'best' })).toBe('accuracy must be one of: highest, high, medium, low');
	});

	it('refuses negative, fractional, text and out-of-range numbers', () => {
		expect(validateQrParams({ interval: -1 })).toBe('interval must be a whole number from 0 to 86400');
		expect(validateQrParams({ distance: 1.5 })).toMatch(/^distance must be a whole number/);
		expect(validateQrParams({ angle: '15' })).toMatch(/^angle must be a whole number/);
		expect(validateQrParams({ angle: 361 })).toMatch(/^angle must be a whole number/);
		expect(validateQrParams({ heartbeat: 30 })).toBe('heartbeat must be 0 (off) or at least 60');
		expect(validateQrParams({ ...DEFAULT_QR_PARAMS, heartbeat: 60 })).toBeNull();
	});

	it('refuses booleans given as text', () => {
		expect(validateQrParams({ wakelock: 'true' })).toBe('wakelock must be true or false');
	});

	it('refuses unknown keys, the prototype included', () => {
		expect(validateQrParams({ id: 'x' })).toBe('Unknown QR parameter: id');
		expect(validateQrParams(JSON.parse('{"__proto__": {"a": 1}}'))).toBe('Unknown QR parameter: __proto__');
		expect(validateQrParams({ toString: 1 })).toBe('Unknown QR parameter: toString');
	});

	it('refuses actigraphy, which only a fork of the client reads', () => {
		expect(validateQrParams({ actigraphy: true })).toBe('Unknown QR parameter: actigraphy');
	});

	it('refuses what is not an object', () => {
		for (const v of [null, [], 'x', 3, true]) expect(validateQrParams(v)).toBe('Expected an object');
	});
});

describe('qrQuery', () => {
	it('keeps the fixed order and the client formats, and leaves out what is unset', () => {
		expect(qrQuery({ stop_detection: true, accuracy: 'high', heartbeat: 0 })).toBe(
			'accuracy=high&heartbeat=0&stop_detection=true'
		);
		expect(qrQuery({})).toBe('');
	});

	it('never carries actigraphy, even when it is smuggled into the object', () => {
		const q = qrQuery({ accuracy: 'high', actigraphy: true } as never);
		expect(q).toBe('accuracy=high');
		expect(qrQuery({ ...DEFAULT_QR_PARAMS, actigraphy: true } as never)).not.toContain('actigraphy');
	});
});

describe('osmand.qr_params in the settings registry', () => {
	const schema = getSettingSchema('osmand.qr_params')!;

	it('defaults to what the QR always carried', () => {
		expect(schema.type).toBe('object');
		expect(schema.default).toEqual(DEFAULT_QR_PARAMS);
	});

	it('validates through validateQrParams', () => {
		expect(validateSettingValue(schema, { ...DEFAULT_QR_PARAMS, interval: 5 })).toBeNull();
		expect(validateSettingValue(schema, { interval: 5 })).toBe('accuracy is required');
		expect(validateSettingValue(schema, { bogus: 1 })).toBe('Unknown QR parameter: bogus');
		expect(validateSettingValue(schema, 'x')).toBe('Expected an object');
	});

	it('setSetting stores nothing invalid, and stores a valid value as JSON', async () => {
		const q = vi.mocked(kmQuery);
		q.mockReset();
		expect(await setSetting('osmand.qr_params', { interval: -5 }, 1)).toBe(
			'interval must be a whole number from 0 to 86400'
		);
		expect(q).not.toHaveBeenCalled();
		q.mockResolvedValueOnce({ rows: [], rowCount: 1 } as never);
		const full = { ...DEFAULT_QR_PARAMS, buffer: false };
		expect(await setSetting('osmand.qr_params', full, 1)).toBeNull();
		expect(q.mock.calls[0][1]).toEqual(['osmand.qr_params', JSON.stringify(full), 1]);
	});
});
