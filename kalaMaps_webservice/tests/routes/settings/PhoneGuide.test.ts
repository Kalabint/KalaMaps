import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterNavigate } from '$app/navigation';

// The scroll helper is stubbed to see what each opener brings into view; its own tests
// below take the real one.
vi.mock('../../../src/routes/(protected)/settings/reveal', () => ({
	reveal: vi.fn()
}));

// The real renderer, spied on: its argument is the URL the QR encodes.
vi.mock('uqr', async (importOriginal) => {
	const real = await importOriginal<typeof import('uqr')>();
	return { ...real, renderSVG: vi.fn(real.renderSVG) };
});

import { renderSVG } from 'uqr';
import PhoneGuide from '../../../src/routes/(protected)/settings/connections/PhoneGuide.svelte';
import { phoneSetup, phoneQrUrl, generatePhoneId } from '../../../src/routes/(protected)/settings/connections/phoneSetup';
import { DEFAULT_QR_PARAMS } from '../../../src/lib/shared/phoneQr';
import { reveal } from '../../../src/routes/(protected)/settings/reveal';

const revealMock = vi.mocked(reveal);
/** The last thing brought into view. */
const revealed = () => revealMock.mock.calls.at(-1)?.[0];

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
	revealMock.mockClear();
	vi.mocked(afterNavigate).mockClear();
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
	it('saved settings stay for the next card', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok()));
		const r = render(PhoneGuide, { origin: 'http://h', phones: PHONES });
		await fireEvent.click(r.getByText('QR settings'));
		await fireEvent.input(r.getByTestId('qr-interval'), { target: { value: '5' } });
		await fireEvent.click(r.getByTestId('qr-save'));
		await r.findByText('Saved');
		await fireEvent.click(r.getAllByRole('button', { name: 'Setup' })[0]);
		expect(r.getByTestId('qr-save')).toBeInTheDocument();
		expect(qrUrl().searchParams.get('interval')).toBe('5');
		await fireEvent.click(r.getByText('Done'));
		await fireEvent.click(r.getAllByRole('button', { name: 'Setup' })[1]);
		expect(qrUrl().searchParams.get('interval')).toBe('5');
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

describe('PhoneGuide: where the card opens', () => {
	const draw = (props = {}) =>
		render(PhoneGuide, { origin: 'http://h', phones: PHONES, ...props });
	type View = ReturnType<typeof draw>;
	const rows = (r: View) => [...r.getByTestId('phone-list').querySelectorAll('tbody tr')];
	const button = (r: View, name: string, i = 0) => r.getAllByRole('button', { name })[i];
	const card = (r: View) => r.container.querySelector<HTMLElement>('[data-card]');
	/** The row index of the card's row, -1 when it is not in the table. */
	const cardRow = (r: View) =>
		rows(r).findIndex((tr) => tr.contains(card(r)));

	it.each(['Edit', 'Setup'])('%s opens under its own row and marks it', async (name) => {
		const r = draw();
		await fireEvent.click(button(r, name, 0));
		expect(cardRow(r)).toBe(1);
		expect(rows(r)[0]).toHaveClass('km-open');
		expect(rows(r)[1].querySelector('td')).toHaveAttribute('colspan', '5');
		expect(r.container.querySelectorAll('[data-card]')).toHaveLength(1);
	});

	it.each(['Edit', 'Setup'])('%s on another row moves the card, again closes it', async (name) => {
		const r = draw();
		await fireEvent.click(button(r, name, 0));
		await fireEvent.click(button(r, name, 1));
		expect(cardRow(r)).toBe(2);
		expect(rows(r)[0]).not.toHaveClass('km-open');
		expect(rows(r)[1]).toHaveClass('km-open');
		await fireEvent.click(button(r, name, 1));
		expect(card(r)).toBeNull();
		expect(rows(r)).toHaveLength(2);
		expect(r.container.querySelector('tr.km-open')).toBeNull();
	});

	it('Add stays below the table', async () => {
		const r = draw();
		await fireEvent.click(r.getByTestId('phone-open'));
		expect(card(r)).not.toBeNull();
		expect(cardRow(r)).toBe(-1);
		expect(r.getByTestId('phone-list').contains(card(r))).toBe(false);
	});

	it('the setup after an add goes under the new row once it is listed', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(201)));
		const r = draw();
		await fireEvent.click(r.getByTestId('phone-open'));
		const uid = (r.getByTestId('phone-uid') as HTMLInputElement).value;
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'New' } });
		await fireEvent.click(r.getByTestId('phone-add'));
		await waitFor(() => expect(r.getByTestId('phone-created')).toBeInTheDocument());
		expect(cardRow(r)).toBe(-1);
		expect(document.activeElement).toBe(card(r));
		revealMock.mockClear();
		const added = { serverId: 'osmand', id: 3, name: 'New', disabled: false, lastFixtime: null, uniqueId: uid };
		await r.rerender({ phones: [...PHONES, added] });
		expect(cardRow(r)).toBe(3);
		expect(rows(r)[2]).toHaveClass('km-open');
		expect(document.activeElement).toBe(card(r));
		await waitFor(() => expect(revealed()).toBe(card(r)));
	});

	it('the setup after a new identifier stays under the same row, also after the reload', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok()));
		const r = draw();
		await fireEvent.click(button(r, 'Edit', 1));
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'fresh-id' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.getByTestId('phone-created')).toBeInTheDocument());
		expect(cardRow(r)).toBe(2);
		await r.rerender({ phones: [PHONES[0], { ...PHONES[1], uniqueId: 'fresh-id' }] });
		expect(cardRow(r)).toBe(2);
	});

	it('a list refresh keeps the typed input, the focus and the scroll position', async () => {
		const r = draw();
		await fireEvent.click(button(r, 'Edit', 1));
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'half typed' } });
		const input = r.getByTestId('phone-name');
		await tick();
		revealMock.mockClear();
		const added = { ...PHONES[0], id: 3, name: 'Third', uniqueId: 'th3' };
		await r.rerender({ phones: [{ ...PHONES[0] }, { ...PHONES[1], lastFixtime: PHONES[0].lastFixtime }, added] });
		expect(r.getByTestId('phone-name')).toBe(input);
		expect((input as HTMLInputElement).value).toBe('half typed');
		expect(document.activeElement).toBe(input);
		expect(cardRow(r)).toBe(2);
		expect(revealMock).not.toHaveBeenCalled();
	});
});

describe('PhoneGuide: bringing a card into view', () => {
	const draw = (props = {}) =>
		render(PhoneGuide, { origin: 'http://h', phones: PHONES, ...props });
	const card = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-card]')!;

	it.each([
		['Add', 'phone-name'],
		['Edit', 'phone-name'],
		['Setup', null]
	])('%s: revealed and focused', async (opener, field) => {
		const r = draw();
		await fireEvent.click(
			opener === 'Add' ? r.getByTestId('phone-open') : r.getAllByRole('button', { name: opener })[0]
		);
		await waitFor(() => expect(revealed()).toBe(card(r.container)));
		expect(document.activeElement).toBe(field ? r.getByTestId(field) : card(r.container));
		if (!field) expect(card(r.container)).toHaveAttribute('tabindex', '-1');
	});

	it('the setup after an identifier change is revealed and focused', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok()));
		const r = draw();
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'fresh-id' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(revealed()).toBe(r.getByTestId('phone-created')));
		expect(document.activeElement).toBe(r.getByTestId('phone-created'));
	});

	it('QR settings, from below the table and from a setup card', async () => {
		const r = draw();
		const shown = () => revealed()?.contains(r.getByTestId('qr-save'));
		await fireEvent.click(r.getByText('QR settings'));
		await waitFor(() => expect(shown()).toBe(true));
		await fireEvent.click(r.getByLabelText('Close the QR settings'));
		await fireEvent.click(r.getAllByRole('button', { name: 'Setup' })[0]);
		await fireEvent.click(r.getByText('QR settings'));
		await waitFor(() => expect(shown()).toBe(true));
		expect(r.getByTestId('phone-list').contains(r.getByTestId('qr-save'))).toBe(true);
	});

	/** Runs what the router's navigation ends with: it took the focus, then calls back. */
	async function navigated() {
		(document.activeElement as HTMLElement).blur();
		revealMock.mockClear();
		for (const [done] of vi.mocked(afterNavigate).mock.calls) done({} as never);
		await new Promise((res) => setTimeout(res));
	}

	it.each([
		['?edit=<id>', { startEditId: 2 }],
		['?guide=phone', { startAdding: true }]
	])('%s: card and name field, again after the navigation', async (_, props) => {
		const r = draw(props);
		await waitFor(() => expect(revealed()).toBe(card(r.container)));
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
		await navigated();
		expect(revealed()).toBe(card(r.container));
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
	});

	it('an unknown ?edit id ends at the top of the block, also after the navigation', async () => {
		const scroll = vi.fn();
		Element.prototype.scrollIntoView = scroll;
		try {
			const r = draw({ startEditId: 99 });
			await navigated();
			expect(scroll).toHaveBeenCalledTimes(2);
			expect(scroll.mock.contexts.every((el) => el === r.container.querySelector('#phone'))).toBe(true);
			expect(revealMock).not.toHaveBeenCalled();
		} finally {
			delete (Element.prototype as Partial<Element>).scrollIntoView;
		}
	});

	it('a later navigation leaves an opened card alone', async () => {
		const r = draw();
		await fireEvent.click(r.getAllByRole('button', { name: 'Edit' })[0]);
		await tick();
		await navigated();
		expect(revealMock).not.toHaveBeenCalled();
	});
});

describe('reveal', () => {
	// The window is 768 high in jsdom.
	const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
	async function run(card: [number, number], row?: [number, number]) {
		const real = await vi.importActual<{ reveal: typeof reveal }>(
			'../../../src/routes/(protected)/settings/reveal'
		);
		const scrollBy = vi.fn();
		vi.stubGlobal('scrollBy', scrollBy);
		document.body.innerHTML = '<table><tbody><tr></tr><tr><td><section></section></td></tr></tbody></table>';
		const section = document.querySelector('section')!;
		section.getBoundingClientRect = rect(...card);
		const first = document.querySelector('tr')!;
		first.getBoundingClientRect = rect(...(row ?? [card[0], card[0]]));
		real.reveal(section);
		document.body.innerHTML = '';
		return scrollBy.mock.calls.map(([o]) => o.top);
	}

	it('leaves a card that is fully in view', async () => {
		expect(await run([100, 700], [-40, 100])).toEqual([]);
	});

	it('centres the card together with its row', async () => {
		// Row and card span 960..1360; their middle goes to 384.
		expect(await run([1000, 1360], [960, 1000])).toEqual([776]);
	});

	it('centres the card alone when the two do not fit', async () => {
		expect(await run([1000, 1700], [900, 1000])).toEqual([966]);
	});

	it('shows the top edge of a card higher than the view', async () => {
		expect(await run([1000, 2000], [960, 1000])).toEqual([1000]);
	});
});
