import { describe, it, expect } from 'vitest';
import { stripApi } from '../../../src/routes/(protected)/settings/connections/tokenExpiry';

describe('stripApi', () => {
	it.each([
		['https://traccar.example/', 'https://traccar.example'],
		['https://traccar.example/api/', 'https://traccar.example'],
		['https://traccar.example/api/oidc', 'https://traccar.example'],
		['https://host.example/traccar/api/oidc/', 'https://host.example/traccar'],
		['https://auth.example/oidc', 'https://auth.example/oidc']
	])('%s -> %s', (url, base) => expect(stripApi(url)).toBe(base));
});
