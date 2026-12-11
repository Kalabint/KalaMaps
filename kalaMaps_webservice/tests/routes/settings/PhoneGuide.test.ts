import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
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

	it('says phones cannot add themselves when auto-register is off', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		expect(getByTestId('phone-next')).toHaveTextContent('phones cannot add themselves');
	});

	it('copies by the clipboard API when there is one', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		const { getAllByText, findByText } = render(PhoneGuide, { origin: 'http://h', autoRegister: true });
		await fireEvent.click(getAllByText('Copy')[0]);
		expect(writeText).toHaveBeenCalledWith('http://h/api/osmand');
		await findByText('Copied');
	});

	it('falls back to selection and execCommand without the clipboard API', async () => {
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		const exec = vi.fn().mockReturnValue(true);
		document.execCommand = exec;
		const { getAllByText, findByText } = render(PhoneGuide, { origin: 'http://h', autoRegister: true });
		await fireEvent.click(getAllByText('Copy')[0]);
		expect(exec).toHaveBeenCalledWith('copy');
		expect(window.getSelection()?.toString()).toBe('http://h/api/osmand');
		await findByText('Copied');
	});

	it('asks for Ctrl+C when nothing can copy', async () => {
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		document.execCommand = vi.fn().mockReturnValue(false);
		const { getAllByText, findByText } = render(PhoneGuide, { origin: 'http://h', autoRegister: true });
		await fireEvent.click(getAllByText('Copy')[0]);
		await findByText('Press Ctrl+C');
	});
});
