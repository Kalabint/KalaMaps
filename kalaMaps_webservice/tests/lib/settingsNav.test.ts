import { describe, it, expect } from 'vitest';
import { buildSettingsNav } from '$lib/settingsNav';

describe('buildSettingsNav', () => {
	it('lists System first in the main group, for admins and others', () => {
		for (const isAdmin of [true, false]) {
			const labels = buildSettingsNav({ isAdmin })[0].items.map((i) => i.label);
			expect(labels[0]).toBe('System');
			expect(labels[1]).toBe('Devices');
		}
	});
});
