import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// shareToken.ts reaches the DB only through these two edges; stub them so the
// module imports without a live connection. shareBase itself touches neither.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));
vi.mock('$lib/shared/relayDb', () => ({ resolveSoleTraccarRelay: vi.fn() }));

import { shareBase } from '../../../../src/lib/server/security/shareToken';

const REQUEST = new URL('https://maps.example.org/settings/shares?tab=active');

describe('shareBase', () => {
	beforeEach(() => {
		delete process.env.PUBLIC_SHARE_BASE;
	});
	afterEach(() => {
		delete process.env.PUBLIC_SHARE_BASE;
	});

	it('uses the request origin when PUBLIC_SHARE_BASE is unset', () => {
		// The bug this guards: a hardcoded host here would send every deployment's
		// share links to one server.
		expect(shareBase(REQUEST)).toBe('https://maps.example.org');
	});

	it('drops path, query and port-less host details, keeping only the origin', () => {
		expect(shareBase(new URL('https://host.test:8443/a/b?c=d#e'))).toBe('https://host.test:8443');
	});

	it('prefers PUBLIC_SHARE_BASE over the request origin', () => {
		// The override exists for deployments whose public host differs from the
		// one serving the mint request.
		process.env.PUBLIC_SHARE_BASE = 'https://public.example.net';
		expect(shareBase(REQUEST)).toBe('https://public.example.net');
	});

	it('strips trailing slashes from the override', () => {
		process.env.PUBLIC_SHARE_BASE = 'https://public.example.net///';
		expect(shareBase(REQUEST)).toBe('https://public.example.net');
	});

	it('falls back to the origin when the override is empty', () => {
		process.env.PUBLIC_SHARE_BASE = '';
		expect(shareBase(REQUEST)).toBe('https://maps.example.org');
	});
});
