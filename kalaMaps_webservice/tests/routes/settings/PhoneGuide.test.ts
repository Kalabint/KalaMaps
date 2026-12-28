import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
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

describe('PhoneGuide: the phones', () => {
	it('gives their number with a link to Devices, and no list', () => {
		const { getByTestId, container } = render(PhoneGuide, { origin: 'http://h', phoneCount: 2 });
		expect(getByTestId('phone-count')).toHaveTextContent('2 phones, listed under Devices');
		expect(getByTestId('phone-count').querySelector('a')).toHaveAttribute('href', '/settings/devices');
		expect(container.querySelector('table')).toBeNull();
		expect(getByTestId('phone-open')).toHaveTextContent('Add a phone');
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

describe('PhoneGuide: bringing a card into view', () => {
	const card = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-card]')!;

	it('Add: revealed and the name focused', async () => {
		const r = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(r.getByTestId('phone-open'));
		await waitFor(() => expect(revealed()).toBe(card(r.container)));
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
	});

	it('QR settings are brought into view', async () => {
		const r = render(PhoneGuide, { origin: 'http://h' });
		await fireEvent.click(r.getByText('QR settings'));
		await waitFor(() => expect(revealed()?.contains(r.getByTestId('qr-save'))).toBe(true));
	});

	it('?guide=phone: card and name field, again after the navigation', async () => {
		const r = render(PhoneGuide, { origin: 'http://h', startAdding: true });
		await waitFor(() => expect(revealed()).toBe(card(r.container)));
		// what the router's navigation ends with: it took the focus, then calls back
		(document.activeElement as HTMLElement).blur();
		revealMock.mockClear();
		for (const [done] of vi.mocked(afterNavigate).mock.calls) done({} as never);
		await new Promise((res) => setTimeout(res));
		expect(revealed()).toBe(card(r.container));
		expect(document.activeElement).toBe(r.getByTestId('phone-name'));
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
