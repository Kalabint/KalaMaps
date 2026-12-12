<!--
  The Phones block of Connections: the phones on the OsmAnd receiver, adding or editing one
  (the panel then turns into its setup: QR and values), the QR settings, the auto-register
  switch and the generic addresses for a manual setup.
-->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { renderSVG } from 'uqr';
	import { DEFAULT_QR_PARAMS, type QrParams } from '$lib/shared/phoneQr';
	import { phoneSetup, phoneQrUrl, generatePhoneId, errorOf } from './phoneSetup';
	import { ago } from './ago';
	import CopyField from './CopyField.svelte';
	import QrSettings from './QrSettings.svelte';

	type Phone = {
		serverId: string;
		id: number;
		name: string;
		disabled: boolean;
		lastFixtime: string | null;
		uniqueId?: string;
	};

	let {
		origin,
		autoRegister = false,
		phones = [],
		qrParams = DEFAULT_QR_PARAMS,
		startAdding = false,
		startEditId = null,
		onadded,
		onedited
	}: {
		origin: string;
		autoRegister?: boolean;
		phones?: Phone[];
		/** The saved osmand.qr_params every QR is built from. */
		qrParams?: QrParams;
		/** Open the add panel at once (?guide=phone). */
		startAdding?: boolean;
		/** Open this phone's Edit card at once (?edit=<device id>, from the Devices page). */
		startEditId?: number | null;
		/** After a phone is added: reload the page data, so the list shows it. */
		onadded?: () => void;
		/** After a phone's name or identifier is saved: reload the page data. */
		onedited?: () => void;
	} = $props();

	let setup = $derived(phoneSetup(origin));

	// One panel at a time: the add or edit form, or a phone's setup (QR and values). The setup
	// after an identifier change carries `renamed`: the phone still sends the old one.
	type Panel =
		| { kind: 'add' }
		| { kind: 'edit'; serverId: string; id: number; name: string; uniqueId: string }
		| { kind: 'setup'; name: string; uniqueId: string; renamed?: boolean }
		| null;
	const editStart = untrack(() => phones.find((p) => p.id === startEditId));
	let panel = $state<Panel>(
		untrack(() =>
			editStart
				? {
						kind: 'edit',
						serverId: editStart.serverId,
						id: editStart.id,
						name: editStart.name,
						uniqueId: editStart.uniqueId ?? ''
					}
				: startAdding
					? { kind: 'add' }
					: null
		)
	);
	let showQr = $state(false);
	// Saved here, so a save shows in the open QR at once.
	let params = $state<QrParams>(untrack(() => qrParams));

	// The add form. The id is generated in the browser (crypto), never during SSR.
	let name = $state(editStart?.name ?? '');
	let uniqueId = $state(editStart?.uniqueId ?? '');
	let adding = $state(false);
	let addError = $state('');
	let nameError = $state('');
	let uidError = $state('');
	let nameInput: HTMLInputElement | undefined = $state();
	const UNIQUE_ID = /^[A-Za-z0-9._-]{1,64}$/;

	async function openAdd() {
		panel = { kind: 'add' };
		name = '';
		uniqueId = generatePhoneId();
		addError = nameError = uidError = '';
		await tick();
		nameInput?.focus();
	}
	async function openEdit(p: Phone) {
		showQr = false;
		panel = {
			kind: 'edit',
			serverId: p.serverId,
			id: p.id,
			name: p.name,
			uniqueId: p.uniqueId ?? ''
		};
		name = p.name;
		uniqueId = p.uniqueId ?? '';
		addError = nameError = uidError = '';
		await tick();
		nameInput?.focus();
	}
	function openQr() {
		if (panel?.kind === 'add' || panel?.kind === 'edit') panel = null;
		showQr = true;
	}
	onMount(() => {
		if (panel?.kind === 'edit') nameInput?.focus({ preventScroll: true });
		if (panel?.kind !== 'add') return;
		if (!uniqueId) uniqueId = generatePhoneId();
		nameInput?.focus({ preventScroll: true }); // the page scrolls to the block itself
	});

	async function addPhone() {
		const cur = panel;
		const uid = uniqueId.trim();
		const nm = name.trim();
		nameError = nm ? '' : 'Enter a name.';
		uidError = UNIQUE_ID.test(uid) ? '' : 'Letters, digits, . _ - (up to 64).';
		if (nameError || uidError) return;
		adding = true;
		addError = '';
		try {
			const res = await fetch('/api/devices/phone', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: nm, uniqueId: uid })
			});
			if (!res.ok) {
				const msg = await errorOf(res);
				if (panel === cur) addError = msg; // not into another card
				return;
			}
			if (panel === cur) panel = { kind: 'setup', name: nm, uniqueId: uid };
			onadded?.();
		} catch {
			if (panel === cur) addError = 'The request failed.';
		} finally {
			adding = false;
		}
	}

	async function savePhone() {
		if (panel?.kind !== 'edit') return;
		const cur = panel;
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
			panel = null;
			return;
		}
		adding = true;
		addError = '';
		try {
			const res = await fetch(`/api/devices/${cur.id}/phone`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ serverId: cur.serverId, ...change })
			});
			if (!res.ok) {
				const msg = await errorOf(res);
				if (panel === cur) {
					if (res.status === 409) uidError = msg;
					else addError = msg;
				}
				return;
			}
			if (panel === cur)
				panel = change.uniqueId ? { kind: 'setup', name: nm, uniqueId: uid, renamed: true } : null;
			onedited?.();
		} catch {
			if (panel === cur) addError = 'The request failed.';
		} finally {
			adding = false;
		}
	}

	let shown = $derived(panel?.kind === 'setup' ? panel : null);
	let shownSetup = $derived(shown ? phoneSetup(origin, shown.uniqueId) : null);
	// Rendered here from our own string (the id is URL-encoded).
	let qrSvg = $derived(
		shown ? renderSVG(phoneQrUrl(origin, shown.uniqueId, params), { border: 4, ecc: 'M' }) : ''
	);

	let toggleError = $state('');
	async function setAutoRegister(box: HTMLInputElement) {
		const on = box.checked;
		toggleError = '';
		const res = await fetch('/api/settings/osmand.auto_register', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ value: on })
		}).catch(() => null);
		if (res?.ok) autoRegister = on;
		else {
			toggleError = res ? await errorOf(res) : 'The request failed.';
			box.checked = autoRegister = !on; // the box follows the stored state
		}
	}
</script>

<div class="blk" id="phone">
	<div class="blk-head">
		<div class="lhs">
			<h4>Phones</h4>
			<span class="src">km_devices · source osmand</span>
		</div>
		<span class="rhs"><span>{phones.length} phone{phones.length === 1 ? '' : 's'}</span></span>
	</div>
	<p class="blk-desc">
		Phones that send positions straight to KalaMaps over the OsmAnd protocol (Traccar Client,
		OsmAnd).
	</p>

	{#if phones.length > 0}
		<div class="tscroll km-scroll">
			<table class="dtable phones" data-testid="phone-list">
				<thead>
					<tr>
						<th>Phone</th>
						<th>Identifier</th>
						<th>State</th>
						<th>Last fix</th>
						<th><span class="sr-only">Setup</span></th>
					</tr>
				</thead>
				<tbody>
					{#each phones as p (`${p.serverId}:${p.id}`)}
						<tr>
							<td class="c-name">
								<span class="dev-name">{p.name}</span>
								<span class="dev-id internal">#{p.id}</span>
							</td>
							<td class="c-uid">
								{#if p.uniqueId}<span class="uid">{p.uniqueId}</span>{/if}
							</td>
							<td class="c-state">
								{#if p.disabled}
									<span class="mini-badge pend" title="Enable it under Settings > Devices"
										>Pending</span
									>
								{:else}
									<span class="mini-badge on">Enabled</span>
								{/if}
							</td>
							<td class="c-fix">{p.lastFixtime ? ago(p.lastFixtime) : 'no fix yet'}</td>
							<td class="c-act">
								{#if p.uniqueId}
									<button
										type="button"
										class="abtn"
										disabled={adding}
										onclick={() =>
											(panel = { kind: 'setup', name: p.name, uniqueId: p.uniqueId ?? '' })}
										>Setup</button
									>
								{/if}
								<button type="button" class="abtn" disabled={adding} onclick={() => openEdit(p)}
									>Edit</button
								>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if panel?.kind === 'add' || panel?.kind === 'edit'}
		{@const editing = panel.kind === 'edit'}
		<section class="card" aria-label={editing ? 'Edit a phone' : 'Add a phone'}>
			<div class="card-head">
				<h2>{editing ? 'Edit phone' : 'Add a phone'}</h2>
				<button
					type="button"
					class="card-x"
					onclick={() => (panel = null)}
					aria-label="Close the form">✕</button
				>
			</div>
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
							bind:this={nameInput}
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
					<button type="button" class="btn btn-ghost" onclick={() => (panel = null)}>Cancel</button>
				</div>
			</form>
		</section>
	{:else if shown && shownSetup}
		<section class="card" data-testid="phone-created" aria-label="Set up {shown.name}">
			<div class="card-head">
				<h2>{shown.name}</h2>
				<button
					type="button"
					class="card-x"
					onclick={() => (panel = null)}
					aria-label="Close the setup">✕</button
				>
			</div>
			<div class="setup">
				<figure class="qr-tile">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- uqr output for our own validated string -->
					<div class="qr" data-testid="phone-qr">{@html qrSvg}</div>
					<figcaption>Scan with Traccar Client</figcaption>
				</figure>
				<div class="values">
					<CopyField label="Identifier" value={shown.uniqueId} testid="phone-created-uid" />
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
			{#if shown.renamed}
				<p class="renamed" data-testid="phone-renamed">
					The phone keeps sending the old identifier until it scans this QR or the identifier is
					changed in the app. Those fixes are refused, or with auto-register on they re-appear as a
					pending device: Dismiss it, do not enable it.
				</p>
			{/if}
			<div class="acts">
				<button type="button" class="btn btn-accent" onclick={() => (panel = null)}>Done</button>
				{#if !showQr}
					<button type="button" class="btn btn-ghost" onclick={() => (showQr = true)}
						>QR settings</button
					>
				{/if}
			</div>
		</section>
	{/if}

	{#if showQr}
		<QrSettings {params} onsaved={(p) => (params = p)} onclose={() => (showQr = false)} />
	{/if}

	{#if !panel}
		<div class="acts starts">
			<button
				type="button"
				class="btn btn-accent"
				data-testid="phone-open"
				disabled={adding}
				onclick={openAdd}>Add a phone</button
			>
			{#if !showQr}
				<button type="button" class="btn btn-ghost" disabled={adding} onclick={openQr}
					>QR settings</button
				>
			{/if}
		</div>
	{/if}

	<div class="set-row autoreg">
		<div class="set-info">
			<div class="keyline">
				<label class="kkey" for="phone-flag">Let unknown phones register</label>
				<span class="ikey internal">osmand.auto_register</span>
			</div>
			<div class="desc" data-testid="phone-next">
				{#if autoRegister}
					An unknown phone appears under <a href="/settings/devices">Settings &gt; Devices</a> as pending
					after its first fix.
				{:else}
					Phones must be added here; an unknown identifier is refused.
				{/if}
			</div>
			{#if toggleError}<div class="desc err">{toggleError}</div>{/if}
		</div>
		<div class="set-ctl">
			<label class="toggle">
				<input
					id="phone-flag"
					type="checkbox"
					data-testid="phone-flag"
					checked={autoRegister}
					onchange={(e) => setAutoRegister(e.currentTarget)}
				/>
				<span class="track"></span><span class="thumb"></span>
			</label>
		</div>
	</div>

	<details class="manual">
		<summary>Manual setup</summary>
		<div class="manual-body">
			<CopyField label="Server URL (Traccar Client)" value={setup.url} testid="phone-url" />
			<CopyField
				label="Web address (OsmAnd online tracking)"
				value={setup.osmand}
				testid="phone-osmand"
			/>
		</div>
	</details>
</div>

<style>
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}
	.phones .uid {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 12.5px;
		color: var(--km-text);
		overflow-wrap: anywhere;
	}
	.phones .c-fix {
		color: var(--km-text-muted);
		white-space: nowrap;
	}
	.phones .c-act {
		text-align: right;
	}
	.mini-badge.pend {
		color: #e3b341;
		background: rgba(227, 179, 65, 0.14);
	}
	.renamed {
		margin: 12px 0 0;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.starts {
		margin-top: 14px;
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
		background: #fff;
		box-sizing: border-box;
	}
	.qr :global(svg) {
		display: block;
		width: 100%;
		height: auto;
	}
	figcaption {
		font-size: 0.8125rem;
		color: var(--km-text-dim);
	}
	.values {
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 46rem;
	}
	.autoreg {
		margin-top: 18px;
	}
	.autoreg .kkey {
		cursor: pointer;
	}
	.autoreg .desc a {
		color: inherit;
	}
	.autoreg .desc.err {
		color: var(--km-danger);
	}
	.manual {
		margin-top: 12px;
	}
	.manual summary {
		cursor: pointer;
		font-size: 12.5px;
		color: var(--km-text-muted);
	}
	.manual summary:hover {
		color: var(--km-text-strong);
	}
	.manual-body {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin-top: 12px;
		max-width: 46rem;
	}

	@media (max-width: 1023px) {
		/* Each phone is a block: name and state, identifier, last fix and Setup. */
		.phones,
		.phones tbody {
			display: block;
		}
		.phones thead {
			display: none;
		}
		.phones tbody tr {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'name state' 'uid uid' 'fix act';
			gap: 0.4rem 1rem;
			align-items: center;
			padding: 0.75rem 0.875rem;
			border-bottom: 1px solid var(--km-divider-soft);
		}
		.phones tbody tr:last-child {
			border-bottom: none;
		}
		.phones tbody td {
			display: block;
			padding: 0;
			border: 0;
		}
		.c-name {
			grid-area: name;
		}
		.c-state {
			grid-area: state;
		}
		.c-uid {
			grid-area: uid;
		}
		.c-fix {
			grid-area: fix;
		}
		.c-act {
			grid-area: act;
		}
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
