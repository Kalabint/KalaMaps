<!--
  The card of one phone: the add form, the edit form, the setup (QR and values) and the QR
  settings. It holds the fields, their validation and the requests; a host says which phone
  and which state (CardState) and hears when it was saved, changed state or closed. Used by
  Settings > Connections (PhoneGuide) and Settings > Devices. Its looks: the styles below
  and connections.css (.phone-card), nothing of the host page's.
-->
<script module lang="ts">
	export type CardState =
		| { kind: 'add' }
		| { kind: 'edit'; serverId: string; id: number; name: string; uniqueId: string }
		| {
				kind: 'setup';
				name: string;
				uniqueId: string;
				/** The phone's row; absent after an add, when the identifier finds it. */
				serverId?: string;
				id?: number;
				/** The identifier changed: the phone still sends the old one. */
				renamed?: boolean;
				/** Start with the QR settings open. */
				qr?: boolean;
		  }
		/** The QR settings alone. */
		| { kind: 'qr' };

	// States that have had their focus: a card that moves to the added phone's row is the same.
	const shown = new WeakSet<CardState>();

	/** The name field of a form, else the card itself. */
	export function focusCard(el: HTMLElement) {
		(el.querySelector<HTMLElement>('[data-focus]') ?? el).focus({ preventScroll: true });
	}
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { renderSVG } from 'uqr';
	import { DEFAULT_QR_PARAMS, type QrParams } from '$lib/shared/phoneQr';
	import { phoneSetup, phoneQrUrl, generatePhoneId, errorOf } from './connections/phoneSetup';
	import CopyField from './connections/CopyField.svelte';
	import QrSettings from './connections/QrSettings.svelte';
	import DemoData from '$lib/components/DemoData.svelte';
	import { reveal } from './reveal';
	import './connections/connections.css';

	let {
		card,
		origin,
		qrParams = DEFAULT_QR_PARAMS,
		onchange,
		onsaved,
		onbusy,
		onqrsaved
	}: {
		card: CardState;
		origin: string;
		/** The saved osmand.qr_params every QR is built from. */
		qrParams?: QrParams;
		/** The card of `from` wants to be `to`; null closes it. Ignore it if `from` is gone. */
		onchange: (from: CardState, to: CardState | null) => void;
		/** A phone was added, or its name or identifier saved: reload the page data. */
		onsaved?: (what: 'add' | 'edit') => void;
		/** A request started or ended; it may end after the card is closed. */
		onbusy?: (busy: boolean) => void;
		onqrsaved?: (params: QrParams) => void;
	} = $props();

	let name = $state('');
	let uniqueId = $state('');
	let adding = $state(false);
	let addError = $state('');
	let nameError = $state('');
	let uidError = $state('');
	let showQr = $state(false);
	const UNIQUE_ID = /^[A-Za-z0-9._-]{1,64}$/;

	function fill(c: CardState) {
		name = c.kind === 'edit' ? c.name : '';
		// A new id is generated in the browser (crypto), never during SSR.
		uniqueId =
			c.kind === 'edit'
				? c.uniqueId
				: c.kind === 'add' && typeof window !== 'undefined'
					? generatePhoneId()
					: '';
		addError = nameError = uidError = '';
		showQr = c.kind === 'qr' || (c.kind === 'setup' && !!c.qr);
	}
	// The fields are filled when the host hands over another state, and never otherwise, so
	// a reload of the list leaves what is typed.
	let filled = untrack(() => card);
	untrack(() => fill(card));
	$effect.pre(() => {
		if (card === filled) return;
		filled = card;
		untrack(() => fill(card));
	});

	// Saved here, so a save shows in the open QR at once.
	let params = $derived(qrParams);
	function qrSaved(p: QrParams) {
		params = p;
		onqrsaved?.(p);
	}

	// The card takes this action, so whatever opens one gets focus and scroll.
	function opened(el: HTMLElement) {
		const moved = shown.has(card);
		shown.add(card);
		if (!moved || document.activeElement === document.body) focusCard(el);
		tick().then(() => reveal(el));
	}
	// The QR settings are brought into view when asked for, not when they come with a card.
	let qrAsked = false;
	function qrShown(el: HTMLElement) {
		if (qrAsked || card.kind === 'qr') tick().then(() => reveal(el));
		qrAsked = false;
	}
	function openQr() {
		qrAsked = true;
		showQr = true;
	}
	function closeQr() {
		showQr = false;
		if (card.kind === 'qr') onchange(card, null);
	}
	const close = () => onchange(card, null);

	async function addPhone() {
		const cur = card;
		// Taken before the request: the answer may arrive after this card is gone.
		const [done, saved, busy] = [onchange, onsaved, onbusy];
		const uid = uniqueId.trim();
		const nm = name.trim();
		nameError = nm ? '' : 'Enter a name.';
		uidError = UNIQUE_ID.test(uid) ? '' : 'Letters, digits, . _ - (up to 64).';
		if (nameError || uidError) return;
		adding = true;
		busy?.(true);
		addError = '';
		try {
			const res = await fetch('/api/devices/phone', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: nm, uniqueId: uid })
			});
			if (!res.ok) {
				const msg = await errorOf(res);
				if (card === cur) addError = msg; // not into another card
				return;
			}
			done(cur, { kind: 'setup', name: nm, uniqueId: uid });
			saved?.('add');
		} catch {
			if (card === cur) addError = 'The request failed.';
		} finally {
			adding = false;
			busy?.(false);
		}
	}

	async function savePhone() {
		if (card.kind !== 'edit') return;
		const cur = card;
		const [done, saved, busy] = [onchange, onsaved, onbusy];
		const uid = uniqueId.trim();
		const nm = name.trim();
		nameError = nm ? '' : 'Enter a name.';
		// An unchanged identifier is not checked: the receiver also accepts ones the add rule
		// refuses (auto-registered 'Pixel 7'), and such a phone must still be renamable.
		const uidChanged = uid !== cur.uniqueId;
		uidError = !uidChanged || UNIQUE_ID.test(uid) ? '' : 'Letters, digits, . _ - (up to 64).';
		if (nameError || uidError) return;
		const change: { name?: string; uniqueId?: string } = {};
		if (nm !== cur.name) change.name = nm;
		if (uidChanged) change.uniqueId = uid;
		if (!change.name && !change.uniqueId) {
			done(cur, null);
			return;
		}
		adding = true;
		busy?.(true);
		addError = '';
		try {
			const res = await fetch(`/api/devices/${cur.id}/phone`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ serverId: cur.serverId, ...change })
			});
			if (!res.ok) {
				const msg = await errorOf(res);
				if (card === cur) {
					if (res.status === 409) uidError = msg;
					else addError = msg;
				}
				return;
			}
			done(
				cur,
				change.uniqueId
					? {
							kind: 'setup',
							serverId: cur.serverId,
							id: cur.id,
							name: nm,
							uniqueId: uid,
							renamed: true
						}
					: null
			);
			saved?.('edit');
		} catch {
			if (card === cur) addError = 'The request failed.';
		} finally {
			adding = false;
			busy?.(false);
		}
	}

	let shownState = $derived(card.kind === 'setup' ? card : null);
	let shownSetup = $derived(shownState ? phoneSetup(origin, shownState.uniqueId) : null);
	// Rendered here from our own string (the id is URL-encoded).
	let qrSvg = $derived(
		shownState
			? renderSVG(phoneQrUrl(origin, shownState.uniqueId, params), { border: 4, ecc: 'M' })
			: ''
	);
</script>

<div class="phone-card">
	{#if card.kind === 'add' || card.kind === 'edit'}
		{@const editing = card.kind === 'edit'}
		<section
			class="card"
			aria-label={editing ? 'Edit a phone' : 'Add a phone'}
			data-card
			use:opened
		>
			<div class="card-head">
				<h2>{editing ? 'Edit phone' : 'Add a phone'}</h2>
				<button type="button" class="card-x" onclick={close} aria-label="Close the form">✕</button>
			</div>
			{#if !editing}<DemoData kind="add" />{/if}
			<form
				class="add"
				novalidate
				onsubmit={(e) => {
					e.preventDefault();
					if (editing) savePhone();
					else addPhone();
				}}
			>
				<div class="fields">
					<label class="fld f-name">
						<span>Name</span>
						<input
							data-testid="phone-name"
							data-focus
							bind:value={name}
							oninput={() => (nameError = '')}
							maxlength="100"
							autocomplete="off"
							aria-invalid={nameError ? 'true' : undefined}
						/>
						{#if nameError}<span class="fld-err">{nameError}</span>{/if}
					</label>
					<div class="fld f-uid">
						<label for="phone-uid">Identifier</label>
						<div class="uid-row">
							<input
								id="phone-uid"
								class="mono"
								data-testid="phone-uid"
								bind:value={uniqueId}
								oninput={() => (uidError = '')}
								maxlength="64"
								autocomplete="off"
								spellcheck="false"
								aria-invalid={uidError ? 'true' : undefined}
							/>
							<button
								type="button"
								class="btn btn-ghost"
								data-testid="phone-generate"
								onclick={() => {
									uniqueId = generatePhoneId();
									uidError = '';
								}}>New id</button
							>
						</div>
						{#if uidError}<span class="fld-err">{uidError}</span>{/if}
					</div>
				</div>
				{#if addError}<p class="form-error" data-testid="phone-add-error">{addError}</p>{/if}
				<div class="acts">
					<button
						type="submit"
						class="btn btn-accent"
						data-testid={editing ? 'phone-save' : 'phone-add'}
						disabled={adding}
						>{editing ? (adding ? 'Saving…' : 'Save') : adding ? 'Adding…' : 'Add'}</button
					>
					<button type="button" class="btn btn-ghost" onclick={close}>Cancel</button>
				</div>
			</form>
		</section>
	{:else if shownState && shownSetup}
		<section
			class="card"
			data-testid="phone-created"
			aria-label="Set up {shownState.name}"
			tabindex="-1"
			data-card
			use:opened
		>
			<div class="card-head">
				<h2>{shownState.name}</h2>
				<button type="button" class="card-x" onclick={close} aria-label="Close the setup">✕</button>
			</div>
			<div class="setup">
				<figure class="qr-tile">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- uqr output for our own validated string -->
					<div class="qr" data-testid="phone-qr">{@html qrSvg}</div>
					<figcaption>Scan with Traccar Client</figcaption>
				</figure>
				<div class="values">
					<CopyField label="Identifier" value={shownState.uniqueId} testid="phone-created-uid" />
					<CopyField
						label="Server URL (Traccar Client)"
						value={shownSetup.url}
						testid="phone-created-url"
					/>
					<CopyField
						label="Web address (OsmAnd online tracking)"
						value={shownSetup.osmand}
						testid="phone-created-osmand"
					/>
				</div>
			</div>
			{#if shownState.renamed}
				<p class="renamed" data-testid="phone-renamed">
					The phone keeps sending the old identifier until it scans this QR or the identifier is
					changed in the app. Those fixes are refused, or with auto-register on they re-appear as a
					pending device: Dismiss it, do not enable it.
				</p>
			{/if}
			<div class="acts">
				<button type="button" class="btn btn-accent" onclick={close}>Done</button>
				{#if !showQr}
					<button type="button" class="btn btn-ghost" onclick={openQr}>QR settings</button>
				{/if}
			</div>
		</section>
	{/if}

	{#if showQr}
		<div use:qrShown>
			<QrSettings {params} onsaved={qrSaved} onclose={closeQr} />
		</div>
	{/if}
</div>

<style>
	/* Set here: a table cell would hand down its own. */
	.phone-card {
		font-size: 1rem;
		font-weight: 400;
		color: var(--km-text);
		text-align: left;
		white-space: normal;
	}
	.renamed {
		margin: 12px 0 0;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.fields {
		display: flex;
		flex-wrap: wrap;
		gap: 12px 16px;
	}
	/* .fields in the selector: it must outrank connections.css' field width. */
	.fields .f-name {
		flex: 1 1 14rem;
		max-width: 24rem;
	}
	.fields .f-uid {
		flex: 1 1 18rem;
		max-width: 28rem;
	}
	.uid-row {
		display: flex;
		gap: 8px;
	}
	.uid-row input {
		flex: 1 1 auto;
		min-width: 0;
	}
	.uid-row .btn {
		padding: 0 14px;
		white-space: nowrap;
	}
	.setup {
		display: flex;
		/* The values go under the QR where the card stands in a narrow column. */
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 22px;
	}
	.qr-tile {
		flex: 0 0 auto;
		margin: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
	}
	.qr {
		width: 220px;
		max-width: 100%;
		padding: 6px;
		border-radius: var(--km-r-sm);
		background: var(--km-paper);
		box-sizing: border-box;
	}
	.qr :global(svg) {
		display: block;
		width: 100%;
		height: auto;
	}
	figcaption {
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.values {
		flex: 1 1 16rem;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 46rem;
	}

	@media (max-width: 1023px) {
		.fields .f-name,
		.fields .f-uid {
			flex-basis: 100%;
			max-width: none;
		}
		.uid-row .btn {
			min-height: 36px;
		}
		.setup {
			flex-direction: column;
			align-items: stretch;
		}
		.qr-tile {
			align-self: center;
		}
	}
</style>
