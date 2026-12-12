import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

// The real renderer, spied on: its argument is the URL the QR encodes.
vi.mock('uqr', async (importOriginal) => {
	const real = await importOriginal<typeof import('uqr')>();
	return { ...real, renderSVG: vi.fn(real.renderSVG) };
});

import { renderSVG } from 'uqr';
import PhoneGuide from '../../../src/routes/(protected)/settings/connections/PhoneGuide.svelte';
import { phoneSetup, phoneQrUrl, generatePhoneId } from '../../../src/routes/(protected)/settings/connections/phoneSetup';
import { DEFAULT_QR_PARAMS } from '../../../src/lib/shared/phoneQr';

const renderMock = vi.mocked(renderSVG);
/** The URL the QR on screen encodes. */
const qrUrl = () => new URL(renderMock.mock.calls.at(-1)![0] as string);

const PHONES = [
	{ serverId: 'osmand', id: 1, name: 'Kala phone', disabled: false, lastFixtime: new Date(Date.now() - 3 * 3600_000).toISOString(), uniqueId: 'kp1' },
	{ serverId: 'osmand', id: 2, name: 'Stranger', disabled: true, lastFixtime: null, uniqueId: 'zz9' }
];

const ok = (status = 200, body = '{}') => new Response(body, { status });

// A block body: a function returned from beforeEach would run as its teardown.
beforeEach(() => {
	renderMock.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('phoneSetup', () => {
	it('encodes a real id, so # & = and spaces cannot change the address', () => {
		const s = phoneSetup('https://km.example', 'a#b&lat=0 x');
		expect(s.osmand).toBe(
			'https://km.example/api/osmand?id=a%23b%26lat%3D0%20x&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}'
		);
		expect(new URL(s.osmand.replace(/\{\d\}/g, '1')).searchParams.get('id')).toBe('a#b&lat=0 x');
	});

	it('builds both addresses from the origin', () => {
		const s = phoneSetup('https://km.example');
		expect(s.url).toBe('https://km.example/api/osmand');
		expect(s.osmand).toBe(
			'https://km.example/api/osmand?id=<device id>&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}'
		);
	});
});

describe('phoneQrUrl', () => {
	it('with the defaults: the id and the client defaults in the formats the client parses', () => {
		const u = new URL(phoneQrUrl('https://km.example', 'ab.c_1-Z', DEFAULT_QR_PARAMS));
		expect(u.origin + u.pathname).toBe('https://km.example/api/osmand');
		expect([...u.searchParams]).toEqual([
			['id', 'ab.c_1-Z'],
			['accuracy', 'highest'],
			['distance', '1'],
			['interval', '1'],
			['angle', '15'],
			['heartbeat', '3000'],
			['wakelock', 'true'],
			['stop_detection', 'false']
		]);
	});

	it('carries only the settings given, in the fixed order', () => {
		const url = phoneQrUrl('http://h', 'p1', { buffer: false, interval: 30, accuracy: 'low' });
		expect(url).toBe('http://h/api/osmand?id=p1&accuracy=low&interval=30&buffer=false');
	});

	it('is the id alone without settings', () => {
		expect(phoneQrUrl('http://h', 'p1', {})).toBe('http://h/api/osmand?id=p1');
	});

	it('encodes the id', () => {
		expect(phoneQrUrl('http://h', 'a b&c', DEFAULT_QR_PARAMS)).toContain('id=a%20b%26c&accuracy=');
	});
});

describe('generatePhoneId', () => {
	it('is 12 lowercase letters and digits, different each time', () => {
		const ids = new Set(Array.from({ length: 50 }, () => generatePhoneId()));
		expect(ids.size).toBe(50);
		for (const id of ids) expect(id).toMatch(/^[a-z0-9]{12}$/);
	});
});

describe('PhoneGuide: auto-register', () => {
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

	it('the switch PUTs the setting and swaps the text', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		await fireEvent.click(getByTestId('phone-flag'));
		await waitFor(() => expect(getByTestId('phone-next')).toHaveTextContent('as pending'));
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/settings/osmand.auto_register',
			expect.objectContaining({ method: 'PUT', body: JSON.stringify({ value: true }) })
		);
	});

	it('the switch goes back when the PUT fails, with the error shown', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(500, JSON.stringify({ message: 'nope' }))));
		const { getByTestId, findByText } = render(PhoneGuide, { origin: 'http://h', autoRegister: false });
		const box = getByTestId('phone-flag') as HTMLInputElement;
		await fireEvent.click(box);
		await findByText('nope');
		expect(box.checked).toBe(false);
		expect(getByTestId('phone-next')).toHaveTextContent('Phones must be added here');
	});
});

describe('PhoneGuide: the phone list', () => {
	it('lists each phone with its identifier, state and last fix', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', phones: PHONES });
		const rows = getByTestId('phone-list').querySelectorAll('tbody tr');
		expect(rows).toHaveLength(2);
		expect(rows[0]).toHaveTextContent('Kala phone');
		expect(rows[0]).toHaveTextContent('kp1');
		expect(rows[0]).toHaveTextContent('Enabled');
		expect(rows[0]).toHaveTextContent('about 3 hours ago');
		expect(rows[1]).toHaveTextContent('Pending');
		expect(rows[1]).toHaveTextContent('no fix yet');
	});

	it('no list without phones, only the action', () => {
		const { queryByTestId, getByTestId } = render(PhoneGuide, { origin: 'http://h', phones: [] });
		expect(queryByTestId('phone-list')).toBeNull();
		expect(getByTestId('phone-open')).toHaveTextContent('Add a phone');
	});

	it("Setup re-opens a phone's setup: its QR and values", async () => {
		const { getAllByRole, getByTestId } = render(PhoneGuide, { origin: 'http://h', phones: PHONES });
		await fireEvent.click(getAllByRole('button', { name: 'Setup' })[1]);
		expect(getByTestId('phone-created')).toHaveTextContent('Stranger');
		expect(getByTestId('phone-created-uid')).toHaveTextContent('zz9');
		expect(getByTestId('phone-created-osmand')).toHaveTextContent('/api/osmand?id=zz9&lat=');
		expect(getByTestId('phone-qr').querySelector('svg')).not.toBeNull();
		expect(qrUrl().searchParams.get('id')).toBe('zz9');
	});
});

describe('PhoneGuide: adding a phone', () => {
	it('opens the form with a generated id, adds the phone and turns into its setup', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok(201));
		vi.stubGlobal('fetch', fetchMock);
		const onadded = vi.fn();
		const { getByTestId, queryByTestId } = render(PhoneGuide, { origin: 'http://h', onadded });
		expect(queryByTestId('phone-name')).toBeNull();
		await fireEvent.click(getByTestId('phone-open'));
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
		expect(onadded).toHaveBeenCalledOnce();
		expect(queryByTestId('phone-name')).toBeNull();
		expect(getByTestId('phone-qr').querySelector('svg')).not.toBeNull();
		expect(qrUrl().toString()).toBe(phoneQrUrl('http://h', chosen, DEFAULT_QR_PARAMS));
		expect(getByTestId('phone-created-uid')).toHaveTextContent(chosen);
		expect(getByTestId('phone-created-url')).toHaveTextContent('http://h/api/osmand');
		expect(getByTestId('phone-created-osmand')).toHaveTextContent(`/api/osmand?id=${chosen}&lat=`);
	});

	it('?guide=phone: the form is open at once, the name field focused', () => {
		const { getByTestId } = render(PhoneGuide, { origin: 'http://h', startAdding: true });
		expect((getByTestId('phone-uid') as HTMLInputElement).value).toMatch(/^[a-z0-9]{12}$/);
		expect(document.activeElement).toBe(getByTestId('phone-name'));
	});

	it('says what is missing beside the fields, and sends nothing', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, findByText } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByTestId('phone-open'));
		await fireEvent.click(getByTestId('phone-add'));
		await findByText('Enter a name.');
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'p' } });
		await fireEvent.input(getByTestId('phone-uid'), { target: { value: 'a b' } });
		await fireEvent.click(getByTestId('phone-add'));
		await findByText('Letters, digits, . _ - (up to 64).');
		expect(getByTestId('phone-uid')).toHaveAttribute('aria-invalid', 'true');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('shows the server error when adding fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(ok(409, JSON.stringify({ message: 'A device with this identifier already exists' })))
		);
		const { getByTestId, queryByTestId } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByTestId('phone-open'));
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'p' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-add-error')).toHaveTextContent('already exists'));
		expect(queryByTestId('phone-created')).toBeNull();
	});

	it("a failed add does not bring back the previous phone's setup and QR", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(ok(201))
			.mockResolvedValueOnce(ok(409, JSON.stringify({ message: 'exists' })));
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, getByText, queryByTestId } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByTestId('phone-open'));
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'A' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-created')).toBeInTheDocument());
		await fireEvent.click(getByText('Done'));
		expect(queryByTestId('phone-created')).toBeNull();
		await fireEvent.click(getByTestId('phone-open'));
		await fireEvent.input(getByTestId('phone-name'), { target: { value: 'B' } });
		await fireEvent.click(getByTestId('phone-add'));
		await waitFor(() => expect(getByTestId('phone-add-error')).toHaveTextContent('exists'));
		expect(queryByTestId('phone-created')).toBeNull();
		expect(queryByTestId('phone-qr')).toBeNull();
	});
});

describe('PhoneGuide: editing a phone', () => {
	const open = async (i = 0) => {
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES });
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[i]);
		return r;
	};

	it('Edit opens the card pre-filled with the name and identifier', async () => {
		const { getByTestId, queryByTestId } = await open();
		expect((getByTestId('phone-name') as HTMLInputElement).value).toBe('Kala phone');
		expect((getByTestId('phone-uid') as HTMLInputElement).value).toBe('kp1');
		expect(getByTestId('phone-generate')).toBeInTheDocument();
		expect(queryByTestId('phone-add')).toBeNull();
	});

	it('a name-only save PATCHes just the name, closes the card and reloads', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const onedited = vi.fn();
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES, onedited });
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Renamed' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.queryByTestId('phone-name')).toBeNull());
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/devices/1/phone',
			expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ serverId: 'osmand', name: 'Renamed' }) })
		);
		expect(r.queryByTestId('phone-created')).toBeNull();
		expect(onedited).toHaveBeenCalledOnce();
	});

	it('a new identifier turns the card into the setup panel for it, with the re-provision note', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok()));
		const onedited = vi.fn();
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES, onedited });
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'fresh-id' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.getByTestId('phone-created')).toBeInTheDocument());
		expect(qrUrl().searchParams.get('id')).toBe('fresh-id');
		expect(r.getByTestId('phone-created-uid')).toHaveTextContent('fresh-id');
		expect(r.getByTestId('phone-renamed')).toHaveTextContent('old identifier');
		expect(onedited).toHaveBeenCalledOnce();
	});

	it('startEditId (?edit=<id>) opens the matching phone Edit card at once', () => {
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES, startEditId: 2 });
		expect((r.getByTestId('phone-name') as HTMLInputElement).value).toBe('Stranger');
		expect((r.getByTestId('phone-uid') as HTMLInputElement).value).toBe('zz9');
		expect(r.getByTestId('phone-save')).toBeInTheDocument();
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
	});

	it('an unknown ?edit id opens nothing', () => {
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES, startEditId: 99 });
		expect(r.queryByTestId('phone-save')).toBeNull();
	});

	it('renames a phone whose identifier the add rule refuses, sending only the name', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const phones = [{ ...PHONES[0], uniqueId: 'Pixel 7' }];
		const r = render(PhoneGuide, { origin: 'http://h', phones });
		await fireEvent.click(r.getByRole('button', { name: 'Edit' }));
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Renamed' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.queryByTestId('phone-name')).toBeNull());
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/devices/1/phone',
			expect.objectContaining({ body: JSON.stringify({ serverId: 'osmand', name: 'Renamed' }) })
		);
	});

	it('a late 409 does not land in another card; the row buttons wait for the request', async () => {
		let answer!: (r: Response) => void;
		vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>((res) => (answer = res))));
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES });
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'zz9' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.getAllByRole('button', { name: 'Edit' })[0]).toBeDisabled());
		await fireEvent.click(r.getByLabelText('Close the form'));
		answer(ok(409, JSON.stringify({ message: 'taken' })));
		await waitFor(() => expect(r.getAllByRole('button', { name: 'Edit' })[1]).toBeEnabled());
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[1]);
		expect(r.queryByText('taken')).toBeNull();
		expect(r.getByTestId('phone-uid')).not.toHaveAttribute('aria-invalid');
	});

	it('shows a 409 on the identifier field and stays open', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(ok(409, JSON.stringify({ message: 'A device with this identifier already exists' })))
		);
		const r = await open();
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'zz9' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await r.findByText('A device with this identifier already exists');
		expect(r.getByTestId('phone-uid')).toHaveAttribute('aria-invalid', 'true');
		expect(r.queryByTestId('phone-created')).toBeNull();
	});

	it('one card at a time: Edit replaces Add, Setup and QR settings, and the reverse', async () => {
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES, startAdding: true });
		expect(r.getByLabelText('Add a phone', { selector: 'section' })).toBeInTheDocument();
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[1]);
		expect(r.queryByLabelText('Add a phone', { selector: 'section' })).toBeNull();
		expect((r.getByTestId('phone-name') as HTMLInputElement).value).toBe('Stranger');
		await fireEvent.click(r.getAllByRole('button', { name: 'Setup' })[0]);
		expect(r.queryByTestId('phone-save')).toBeNull();
		expect(r.getByTestId('phone-created')).toBeInTheDocument();
		await fireEvent.click(r.getByText('QR settings'));
		expect(r.getByTestId('qr-save')).toBeInTheDocument();
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		expect(r.queryByTestId('phone-created')).toBeNull();
		expect(r.queryByTestId('qr-save')).toBeNull();
		expect(r.getByTestId('phone-save')).toBeInTheDocument();
	});
});

describe('PhoneGuide: QR settings', () => {
	it('builds the QR from the saved settings', async () => {
		const { getAllByRole } = render(PhoneGuide, {
			origin: 'http://h',
			phones: PHONES,
			qrParams: { accuracy: 'medium', interval: 60, buffer: false }
		});
		await fireEvent.click(getAllByRole('button', { name: 'Setup' })[0]);
		expect(qrUrl().toString()).toBe('http://h/api/osmand?id=kp1&accuracy=medium&interval=60&buffer=false');
	});

	it('saves through the settings API and the open QR follows', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const { getAllByRole, getByText, getByTestId, findByText } = render(PhoneGuide, {
			origin: 'http://h',
			phones: PHONES,
			qrParams: DEFAULT_QR_PARAMS
		});
		await fireEvent.click(getAllByRole('button', { name: 'Setup' })[0]);
		await fireEvent.click(getByText('QR settings'));
		await fireEvent.change(getByTestId('qr-accuracy'), { target: { value: 'high' } });
		await fireEvent.input(getByTestId('qr-interval'), { target: { value: '5' } });
		await fireEvent.click(getByTestId('qr-wakelock'));
		const buffer = getByTestId('qr-buffer');
		await fireEvent.click(Array.from(buffer.querySelectorAll('button')).find((b) => b.textContent === 'Off')!);
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('Saved');
		const value = {
			accuracy: 'high',
			distance: 1,
			interval: 5,
			angle: 15,
			heartbeat: 3000,
			wakelock: false,
			stop_detection: false,
			buffer: false
		};
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/settings/osmand.qr_params',
			expect.objectContaining({ method: 'PUT', body: JSON.stringify({ value }) })
		);
		expect(qrUrl().toString()).toBe(phoneQrUrl('http://h', 'kp1', value as never));
		expect(qrUrl().searchParams.get('buffer')).toBe('false');
		expect(qrUrl().searchParams.has('actigraphy')).toBe(false);
	});

	it('refuses a heartbeat under 60 s before sending', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const { getByText, getByTestId, findByText } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByText('QR settings'));
		await fireEvent.input(getByTestId('qr-heartbeat'), { target: { value: '30' } });
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('heartbeat must be 0 (off) or at least 60');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('an emptied number field shows an error and blocks Save', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const { getByText, getByTestId, queryByTestId, findByTestId } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByText('QR settings'));
		expect(queryByTestId('qr-interval-error')).toBeNull();
		await fireEvent.input(getByTestId('qr-interval'), { target: { value: '' } });
		expect((await findByTestId('qr-interval-error')).textContent).toBe('Enter a number');
		const save = getByTestId('qr-save') as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		await fireEvent.submit(save.closest('form')!);
		expect(fetchMock).not.toHaveBeenCalled();
		await fireEvent.input(getByTestId('qr-interval'), { target: { value: '5' } });
		expect(queryByTestId('qr-interval-error')).toBeNull();
		expect(save.disabled).toBe(false);
	});

	it('shows the server error inline', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(400, JSON.stringify({ message: 'Unknown QR parameter: x' }))));
		const { getByText, getByTestId, findByText } = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(getByText('QR settings'));
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('Unknown QR parameter: x');
	});

	it('Reset to defaults deletes the saved value and refills the form', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const { getByText, getByTestId, findByText } = render(PhoneGuide, {
			origin: 'http://h',
			qrParams: { accuracy: 'low', interval: 600 }
		});
		await fireEvent.click(getByText('QR settings'));
		expect((getByTestId('qr-interval') as HTMLInputElement).value).toBe('600');
		await fireEvent.click(getByTestId('qr-reset'));
		await findByText('Defaults restored');
		expect(fetchMock).toHaveBeenCalledWith('/api/settings/osmand.qr_params', { method: 'DELETE' });
		expect((getByTestId('qr-interval') as HTMLInputElement).value).toBe('1');
		expect((getByTestId('qr-accuracy') as HTMLSelectElement).value).toBe('highest');
	});
});

describe('PhoneGuide: copying', () => {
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
