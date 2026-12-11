import { describe, it, expect, vi } from 'vitest';

// The WS relay reads the link through shareTokenDevice; it must carry the secret
// hash so src/server.ts can check the unlock cookie on the upgrade.
let rows: Record<string, unknown>[] = [];
vi.mock('pg', () => ({
	default: {
		Pool: class {
			query = vi.fn(async () => ({ rowCount: rows.length, rows }));
			on() {}
		}
	}
}));

import { shareTokenDevice } from '../../../src/lib/shared/relayDb';

const row = (secret_hash: string | null) => ({
	device_id: '4',
	server_id: 's',
	view_from: new Date(0),
	view_to: null,
	secret_hash
});

describe('shareTokenDevice secret hash', () => {
	it('is returned for a protected link', async () => {
		rows = [row('scrypt:x')];
		expect((await shareTokenDevice('t'))?.secretHash).toBe('scrypt:x');
	});
	it('is null for an open link', async () => {
		rows = [row(null)];
		expect((await shareTokenDevice('t'))?.secretHash).toBeNull();
	});
});
