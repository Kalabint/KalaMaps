import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressedHost } from '$lib/shared/requestHost';

const PROXY = '192.0.2.5';

describe('addressedHost', () => {
	afterEach(() => vi.unstubAllEnvs());

	const addressed = (peer: string, forwarded?: string, host = 'app:3000') => {
		vi.stubEnv('KM_TRUSTED_PROXIES', PROXY);
		return addressedHost(peer, forwarded, host);
	};

	it('takes X-Forwarded-Host from a trusted peer, first entry', () => {
		expect(addressed(PROXY, 'maps.example.org, inner')).toBe('maps.example.org');
		expect(addressed(`::ffff:${PROXY}`, 'maps.example.org')).toBe('maps.example.org');
	});

	it('ignores it from any other peer', () => {
		expect(addressed('192.0.2.6', 'maps.example.org')).toBe('app:3000');
		expect(addressed('', 'maps.example.org')).toBe('app:3000');
	});

	it('falls back to Host without the header', () => {
		expect(addressed(PROXY)).toBe('app:3000');
		expect(addressed(PROXY, '')).toBe('app:3000');
	});

	it('answers in lower case', () => {
		expect(addressed(PROXY, 'Maps.Example.ORG')).toBe('maps.example.org');
		expect(addressed('192.0.2.6', undefined, 'Maps.Example.ORG')).toBe('maps.example.org');
	});
});
