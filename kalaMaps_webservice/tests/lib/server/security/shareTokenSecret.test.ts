import { describe, it, expect, beforeEach, vi } from 'vitest';
import { migrationsSql } from '../../../../src/lib/server/storage/migrations';

const kmQuery = vi.fn();
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: (...a: unknown[]) => kmQuery(...a) }));
vi.mock('$lib/shared/relayDb', () => ({ resolveShareRelay: vi.fn() }));

import {
	createShareToken,
	setShareTokenSecret,
	shareGateOpen,
	unlockShare,
	validateShareToken
} from '../../../../src/lib/server/security/shareToken';
import { shareUnlockValid } from '../../../../src/lib/shared/shareUnlock';

const ARGS = { deviceId: 1, serverId: 's', viewFrom: new Date(0), viewTo: null };

describe('share link secret: storage', () => {
	beforeEach(() => {
		kmQuery.mockReset();
		kmQuery.mockResolvedValue({ rowCount: 1, rows: [] });
	});

	it('adds the column idempotently, in the guarded column list', () => {
		const sql = migrationsSql('before-schema');
		expect(sql).toMatch(/\['km_share_tokens', 'secret_hash', 'text'\]/);
		expect(sql).toContain('NOT EXISTS (SELECT 1 FROM pg_attribute');
	});

	it('stores only a hash of the secret on create', async () => {
		await createShareToken({ ...ARGS, secret: 'Correct Horse 1!' });
		const params = kmQuery.mock.calls[0][1] as unknown[];
		expect(params[7]).toMatch(/^scrypt:/);
		expect(JSON.stringify(params)).not.toContain('Correct Horse');
	});

	it('stores NULL without a secret', async () => {
		await createShareToken(ARGS);
		expect((kmQuery.mock.calls[0][1] as unknown[])[7]).toBeNull();
	});

	it('sets a hashed secret and clears it with null', async () => {
		await setShareTokenSecret('th', 'pw');
		expect(kmQuery.mock.calls[0][1][1]).toMatch(/^scrypt:/);
		await setShareTokenSecret('th', null);
		expect(kmQuery.mock.calls[1][1]).toEqual(['th', null]);
	});

	it('reports unknown rows as false', async () => {
		kmQuery.mockResolvedValue({ rowCount: 0, rows: [] });
		expect(await setShareTokenSecret('nope', 'x')).toBe(false);
	});

	it('validateShareToken carries the stored hash', async () => {
		kmQuery.mockResolvedValue({
			rowCount: 1,
			rows: [
				{ device_id: '4', server_id: 's', view_from: new Date(0), view_to: null, secret_hash: 'h' }
			]
		});
		expect((await validateShareToken('t'))?.secretHash).toBe('h');
	});
});

describe('share link secret: unlock and gate', () => {
	it('a right secret yields a cookie value, a wrong or empty one does not', async () => {
		await createShareToken({ ...ARGS, secret: 'free text, any chars: äöü' }).catch(() => null);
		const hash = (kmQuery.mock.calls.at(-1)?.[1] as unknown[])[7] as string;
		expect(await unlockShare('tok', hash, 'wrong')).toBeNull();
		const v = await unlockShare('tok', hash, 'free text, any chars: äöü');
		expect(v).toBeTruthy();
		expect(shareUnlockValid('tok', hash, v!)).toBe(true);
	});

	it('an unprotected link never unlocks and is always open', async () => {
		expect(await unlockShare('tok', null, 'x')).toBeNull();
		expect(shareGateOpen('tok', { secretHash: null }, undefined)).toBe(true);
	});

	it('a protected link is closed without a valid cookie', () => {
		expect(shareGateOpen('tok', { secretHash: 'h' }, undefined)).toBe(false);
		expect(shareGateOpen('tok', { secretHash: 'h' }, 'bad')).toBe(false);
	});

	it('a cookie stops working after the secret is changed', async () => {
		kmQuery.mockResolvedValue({ rowCount: 1, rows: [] });
		await setShareTokenSecret('th', 'one');
		const h1 = kmQuery.mock.calls.at(-1)![1][1] as string;
		await setShareTokenSecret('th', 'two');
		const h2 = kmQuery.mock.calls.at(-1)![1][1] as string;
		const cookie = (await unlockShare('tok', h1, 'one'))!;
		expect(shareGateOpen('tok', { secretHash: h1 }, cookie)).toBe(true);
		expect(shareGateOpen('tok', { secretHash: h2 }, cookie)).toBe(false);
		// the same secret set again re-salts: that also signs viewers out
		await setShareTokenSecret('th', 'one');
		const h3 = kmQuery.mock.calls.at(-1)![1][1] as string;
		expect(shareGateOpen('tok', { secretHash: h3 }, cookie)).toBe(false);
		// and clearing opens the link
		expect(shareGateOpen('tok', { secretHash: null }, undefined)).toBe(true);
	});
});
