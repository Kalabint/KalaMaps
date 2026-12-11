import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import PhoneGuide from '../../../src/routes/(protected)/settings/connections/PhoneGuide.svelte';
import { phoneSetup, phoneQrUrl, generatePhoneId } from '../../../src/routes/(protected)/settings/connections/phoneSetup';

describe('phoneSetup', () => {
	it('builds both addresses from the origin', () => {
		const s = phoneSetup('https://km.example');
		expect(s.url).toBe('https://km.example/api/osmand');
		expect(s.osmand).toBe(
			'https://km.example/api/osmand?id=<device id>&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}'
		);
	});
});

describe('phoneQrUrl', () => {
	it('carries the id and the client defaults in the formats the client parses', () => {
		const u = new URL(phoneQrUrl('https://km.example', 'ab.c_1-Z'));
		expect(u.origin + u.pathname).toBe('https://km.example/api/osmand');
		expect(Object.fromEntries(u.searchParams)).toEqual({
			id: 'ab.c_1-Z',
			accuracy: 'highest',
			distance: '1',
			interval: '1',
			angle: '15',
			heartbeat: '3000',
			wakelock: 'true',
			stop_detection: 'false'
		});
	});

	it('encodes the id', () => {
		expect(phoneQrUrl('http://h', 'a b&c')).toContain('id=a%20b%26c&accuracy=');
	});
});

describe('generatePhoneId', () => {
	it('is 12 lowercase letters and digits, different each time', () => {
		const ids = new Set(Array.from({ length: 50 }, () => generatePhoneId()));
		expect(ids.size).toBe(50);
		for (const id of ids) expect(id).toMatch(/^[a-z0-9]{12}$/);
	});
});

describe('PhoneGuide', () => {
	it('shows the receiver URL and the pending hint when unknown phones may register', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://192.0.2.10:27155', autoRegister: true });
		expect(getByTestId('phone-url')).toHaveTextContent('http://192.0.2.10:27155/api/osmand');
		expect(getByTestId('phone-next')).toHaveTextContent('appears under');
		expect(getByTestId('phone-next')).toHaveTextContent('as pending');
		expect((getByTestId('phone-flag') as HTMLInputElement).checked).toBe(true);
	});

	it('says phones must be added here when the flag is off', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		expect(getByTestId('phone-next')).toHaveTextContent('Phones must be added here');
		expect((getByTestId('phone-flag') as HTMLInputElement).checked).toBe(false);
	});

	it('the flag switch PUTs the setting and swaps the text', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		await fireEvent.click(getByTestId('phone-flag'));
		await waitFor(() => expect(getByTestId('phone-next')).toHaveTextContent('as pending'));
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/settings/osmand.auto_register',
			expect.objectContaining({ method: 'PUT', body: JSON.stringify({ value: true }) })
		);
		vi.unstubAllGlobals();
	});

	it('generates an id, adds the phone and shows its own settings', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 201 }));
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, queryByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		const uid = getByTestId('phone-uid') as HTMLInputElement;
		expect(uid.value).toMatch(/^[a-z0-9]{12}$/);
		const first = uid.value;
		await fireEvent.click(getByTestId('phone-generate'));
		expect(uid.value).not.toBe(first);
		const chosen = uid.value;
		expect(queryByTestId('phone-created')).toBeNull();
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'Kala phone' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-created')).toBeInTheDocument());
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/devices/phone',
			expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Kala phone', uniqueId: chosen }) })
		);
		expect(getByTestId('phone-qr').querySelector('svg')).not.toBeNull();
		expect(getByTestId('phone-created-uid')).toHaveTextContent(chosen);
		expect(getByTestId('phone-created-url')).toHaveTextContent('http://h/api/osmand');
		expect(getByTestId('phone-created-osmand')).toHaveTextContent(`/api/osmand?id=${chosen}&lat=`);
		vi.unstubAllGlobals();
	});

	it('the flag box goes back when the PUT fails, with the error shown', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'nope' }), { status: 500 }))
		);
		const { getByTestId, findByText } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		const box = getByTestId('phone-flag') as HTMLInputElement;
		await fireEvent.click(box);
		await findByText('nope');
		expect(box.checked).toBe(false);
		expect(getByTestId('phone-next')).toHaveTextContent('Phones must be added here');
		vi.unstubAllGlobals();
	});

	it('a failed add clears the previous phone panel and QR', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response('{}', { status: 201 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'exists' }), { status: 409 }));
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, queryByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'A' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-created')).toBeInTheDocument());
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'B' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-add-error')).toHaveTextContent('exists'));
		expect(queryByTestId('phone-created')).toBeNull();
		expect(queryByTestId('phone-qr')).toBeNull();
		vi.unstubAllGlobals();
	});

	it('shows the server error when adding fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'A device with this identifier already exists' }), { status: 409 })));
		const { getByTestId, queryByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'p' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-add-error')).toHaveTextContent('already exists'));
		expect(queryByTestId('phone-created')).toBeNull();
		vi.unstubAllGlobals();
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
