import { describe, it, expect } from 'vitest';
import { redactToken } from '../../../src/lib/server/security/redactToken';

describe('redactToken', () => {
	it('masks the token on the share page and its subpaths', () => {
		expect(redactToken('/tripshare/abc123')).toBe('/tripshare/<token>');
		expect(redactToken('/tripshare/abc123/track')).toBe('/tripshare/<token>/track');
		expect(redactToken('/tripshare/abc123/__data.json')).toBe('/tripshare/<token>/__data.json');
	});
	it('masks the token on the share-token API', () => {
		expect(redactToken('/api/share-tokens/abc123')).toBe('/api/share-tokens/<token>');
	});
	it('leaves other paths and the collection route alone', () => {
		expect(redactToken('/api/share-tokens')).toBe('/api/share-tokens');
		expect(redactToken('/map')).toBe('/map');
		expect(redactToken('/x/tripshare/abc')).toBe('/x/tripshare/abc');
	});
});
