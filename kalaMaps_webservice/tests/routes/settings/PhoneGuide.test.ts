import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import PhoneGuide from '../../../src/routes/(protected)/settings/connections/PhoneGuide.svelte';
import { phoneSetup } from '../../../src/routes/(protected)/settings/connections/phoneSetup';

describe('phoneSetup', () => {
	it('builds both addresses from the origin', () => {
		const s = phoneSetup('https://km.example');
		expect(s.url).toBe('https://km.example/api/osmand');
		expect(s.osmand).toBe(
			'https://km.example/api/osmand?id=<device id>&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}'
		);
	});
});

describe('PhoneGuide', () => {
	it('shows the receiver URL and the enable-it hint when auto-register is on', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://192.0.2.10:27155', autoRegister: true });
		expect(getByTestId('phone-url')).toHaveTextContent('http://192.0.2.10:27155/api/osmand');
		expect(getByTestId('phone-next')).toHaveTextContent('as disabled after its first fix');
	});

	it('says unknown ids are refused when auto-register is off', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		expect(getByTestId('phone-next')).toHaveTextContent('unknown ids are refused');
	});
});
