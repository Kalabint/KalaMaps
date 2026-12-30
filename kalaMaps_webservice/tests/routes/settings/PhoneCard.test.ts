import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

// The real renderer, spied on: its argument is the URL the QR encodes.
vi.mock('uqr', async (importOriginal) => {
	const real = await importOriginal<typeof import('uqr')>();
	return { ...real, renderSVG: vi.fn(real.renderSVG) };
});

import { renderSVG } from 'uqr';
import PhoneCard, { type CardState } from '../../../src/routes/(protected)/settings/PhoneCard.svelte';
import { phoneQrUrl } from '../../../src/routes/(protected)/settings/connections/phoneSetup';

const renderMock = vi.mocked(renderSVG);
/** The URL the QR on screen encodes. */
const qrUrl = () => new URL(renderMock.mock.calls.at(-1)![0] as string);

const ok = (status = 200, body = '{}') => new Response(body, { status });
const taken = () => ok(409, JSON.stringify({ message: 'A device with this identifier already exists' }));

const ADD: CardState = { kind: 'add' };
const EDIT: CardState = { kind: 'edit', serverId: 'osmand', id: 1, name: 'Kala phone', uniqueId: 'kp1' };
const OTHER: CardState = { kind: 'edit', serverId: 'osmand', id: 2, name: 'Stranger', uniqueId: 'zz9' };
const SETUP: CardState = { kind: 'setup', serverId: 'osmand', id: 1, name: 'Kala phone', uniqueId: 'kp1' };

const draw = (card: CardState, props = {}) => {
	const calls = { onchange: vi.fn(), onsaved: vi.fn(), onbusy: vi.fn() };
	return { ...calls, ...render(PhoneCard, { card, origin: 'http://h', ...calls, ...props }) };
};

// A block body: a function returned from beforeEach would run as its teardown.
beforeEach(() => {
	renderMock.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('PhoneCard: adding', () => {
	it('adds under a generated identifier and asks to turn into the setup', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok(201));
		vi.stubGlobal('fetch', fetchMock);
		const r = draw(ADD);
		const uid = (r.getByTestId('phone-uid') as HTMLInputElement).value;
		expect(uid).toMatch(/^[a-z0-9]{12}$/);
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'New' } });
		await fireEvent.click(r.getByTestId('phone-add'));
		await waitFor(() => expect(r.onsaved).toHaveBeenCalledWith('add'));
		expect(r.onchange).toHaveBeenCalledWith(ADD, { kind: 'setup', name: 'New', uniqueId: uid });
		expect(r.onbusy.mock.calls).toEqual([[true], [false]]);
	});

	it('says what is missing beside the fields, and sends nothing', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const r = draw(ADD);
		await fireEvent.click(r.getByTestId('phone-add'));
		await r.findByText('Enter a name.');
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'p' } });
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'a b' } });
		await fireEvent.click(r.getByTestId('phone-add'));
		await r.findByText('Letters, digits, . _ - (up to 64).');
		expect(r.getByTestId('phone-uid')).toHaveAttribute('aria-invalid', 'true');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('shows the server error when adding fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(taken()));
		const r = draw(ADD);
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'p' } });
		await fireEvent.click(r.getByTestId('phone-add'));
		await waitFor(() => expect(r.getByTestId('phone-add-error')).toHaveTextContent('already exists'));
		expect(r.onchange).not.toHaveBeenCalled();
		expect(r.onsaved).not.toHaveBeenCalled();
	});
});

describe('PhoneCard: editing', () => {
	it('an unchanged identifier is not checked: only the name is sent', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const card: CardState = { ...(EDIT as object), uniqueId: 'Pixel 7' } as CardState;
		const r = draw(card);
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'Renamed' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await waitFor(() => expect(r.onsaved).toHaveBeenCalledWith('edit'));
		expect(r.onchange).toHaveBeenCalledWith(card, null);
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/devices/1/phone',
			expect.objectContaining({ body: JSON.stringify({ serverId: 'osmand', name: 'Renamed' }) })
		);
	});

	it('nothing changed: closes without a request', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const r = draw(EDIT);
		await fireEvent.click(r.getByTestId('phone-save'));
		expect(r.onchange).toHaveBeenCalledWith(EDIT, null);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(r.onsaved).not.toHaveBeenCalled();
	});

	it('shows a 409 on the identifier field and stays open', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(taken()));
		const r = draw(EDIT);
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'zz9' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		await r.findByText('A device with this identifier already exists');
		expect(r.getByTestId('phone-uid')).toHaveAttribute('aria-invalid', 'true');
		expect(r.onchange).not.toHaveBeenCalled();
	});

	/** A save whose answer is held back. */
	async function pending() {
		let answer!: (r: Response) => void;
		vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>((res) => (answer = res))));
		const r = draw(EDIT);
		await fireEvent.input(r.getByTestId('phone-uid'), { target: { value: 'zz9' } });
		await fireEvent.click(r.getByTestId('phone-save'));
		return { r, answer };
	}

	it('a late 409 does not land in the card of another phone', async () => {
		const { r, answer } = await pending();
		await r.rerender({ card: OTHER });
		answer(taken());
		await waitFor(() => expect(r.onbusy).toHaveBeenLastCalledWith(false));
		expect((r.getByTestId('phone-name') as HTMLInputElement).value).toBe('Stranger');
		expect(r.queryByText('A device with this identifier already exists')).toBeNull();
		expect(r.getByTestId('phone-uid')).not.toHaveAttribute('aria-invalid');
	});

	it('an answer after the card is gone still ends busy and reports the save', async () => {
		const { r, answer } = await pending();
		r.unmount();
		answer(ok());
		await waitFor(() => expect(r.onbusy).toHaveBeenLastCalledWith(false));
		expect(r.onsaved).toHaveBeenCalledWith('edit');
		// Named with the state it is for, so the host ignores it once that is gone.
		expect(r.onchange.mock.calls[0][0]).toEqual(EDIT);
	});

	it('fields are refilled by another state only, not by another prop', async () => {
		const r = draw(EDIT);
		await fireEvent.input(r.getByTestId('phone-name'), { target: { value: 'typed' } });
		await r.rerender({ qrParams: { interval: 5 } });
		expect((r.getByTestId('phone-name') as HTMLInputElement).value).toBe('typed');
		await r.rerender({ card: OTHER });
		expect((r.getByTestId('phone-name') as HTMLInputElement).value).toBe('Stranger');
	});

	it('the close button and Cancel ask to close', async () => {
		const r = draw(EDIT);
		await fireEvent.click(r.getByLabelText('Close the form'));
		await fireEvent.click(r.getByText('Cancel'));
		expect(r.onchange.mock.calls).toEqual([
			[EDIT, null],
			[EDIT, null]
		]);
	});
});

describe('PhoneCard: QR settings', () => {
	it('builds the QR from the saved settings', async () => {
		draw(SETUP, { qrParams: { accuracy: 'medium', interval: 60, buffer: false } });
		expect(qrUrl().toString()).toBe('http://h/api/osmand?id=kp1&accuracy=medium&interval=60&buffer=false');
	});

	it('saves through the settings API and the open QR follows', async () => {
		const fetchMock = vi.fn().mockResolvedValue(ok());
		vi.stubGlobal('fetch', fetchMock);
		const onqrsaved = vi.fn();
		const { getByText, getByTestId, findByText } = draw(SETUP, { onqrsaved });
		await fireEvent.click(getByText('QR settings'));
		await fireEvent.change(getByTestId('qr-accuracy'), { target: { value: 'high' } });
		await fireEvent.input(getByTestId('qr-interval'), { target: { value: '5' } });
		await fireEvent.click(getByTestId('qr-wakelock'));
		const buffer = getByTestId('qr-buffer');
		await fireEvent.click(Array.from(buffer.querySelectorAll('button')).find((b) => b.textContent === 'Off')!);
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('Saved');
		expect(onqrsaved).toHaveBeenCalledOnce();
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
		const { getByTestId, findByText } = draw({ kind: 'qr' });
		await fireEvent.input(getByTestId('qr-heartbeat'), { target: { value: '30' } });
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('heartbeat must be 0 (off) or at least 60');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('an emptied number field shows an error and blocks Save', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, queryByTestId, findByTestId } = draw({ kind: 'qr' });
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
		const { getByTestId, findByText } = draw({ kind: 'qr' });
		await fireEvent.click(getByTestId('qr-save'));
		await findByText('Unknown QR parameter: x');
	});

	it('Reset to defaults deletes the saved value and refills the form', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const { getByTestId, findByText } = draw({ kind: 'qr' }, { qrParams: { accuracy: 'low', interval: 600 } });
		expect((getByTestId('qr-interval') as HTMLInputElement).value).toBe('600');
		await fireEvent.click(getByTestId('qr-reset'));
		await findByText('Defaults restored');
		expect(fetchMock).toHaveBeenCalledWith('/api/settings/osmand.qr_params', { method: 'DELETE' });
		expect((getByTestId('qr-interval') as HTMLInputElement).value).toBe('1');
		expect((getByTestId('qr-accuracy') as HTMLSelectElement).value).toBe('highest');
	});
});
