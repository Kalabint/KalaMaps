<!--
  The Phones block of Connections: the phones on the OsmAnd receiver, the card to add, edit
  or set one up (PhoneCard), the auto-register switch and the generic addresses for a manual
  setup. A phone's card opens under its row; the add card, the QR settings alone, and a setup
  whose phone is not in the list yet, below the table.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { DEFAULT_QR_PARAMS, type QrParams } from '$lib/shared/phoneQr';
	import { phoneSetup, errorOf } from './phoneSetup';
	import { ago } from './ago';
	import PhoneCard, { focusCard, type CardState } from '../PhoneCard.svelte';
	import CardRow from '../CardRow.svelte';
	import { reveal } from '../reveal';
	import CopyField from './CopyField.svelte';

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

	// One card at a time.
	const editStart = untrack(() => phones.find((p) => p.id === startEditId));
	const editState = (p: Phone): CardState => ({
		kind: 'edit',
		serverId: p.serverId,
		id: p.id,
		name: p.name,
		uniqueId: p.uniqueId ?? ''
	});
	let panel = $state<CardState | null>(
		untrack(() => (editStart ? editState(editStart) : startAdding ? { kind: 'add' } : null))
	);
	// Saved QR settings stay for the next card.
	let params = $state<QrParams>(untrack(() => qrParams));
	/** A save is on its way: the row buttons wait for it. */
	let adding = $state(false);

	/** The phone whose row the open card belongs under; none puts it below the table. */
	let openPhone = $derived.by(() => {
		const cur = panel;
		if (!cur || cur.kind === 'add' || cur.kind === 'qr') return undefined;
		return phones.find((p) =>
			cur.id === undefined
				? p.uniqueId === cur.uniqueId
				: p.serverId === cur.serverId && p.id === cur.id
		);
	});

	// A second click on the same row's button closes its card.
	function openEdit(p: Phone) {
		panel = panel?.kind === 'edit' && openPhone === p ? null : editState(p);
	}
	function openSetup(p: Phone) {
		panel =
			panel?.kind === 'setup' && openPhone === p
				? null
				: {
						kind: 'setup',
						serverId: p.serverId,
						id: p.id,
						name: p.name,
						uniqueId: p.uniqueId ?? '',
						qr: panel?.kind === 'qr'
					};
	}

	// Arriving by ?edit or ?guide=phone. The router scrolls to #phone, and resets focus from
	// a timer, after this has mounted; a full load scrolls to the hash as late as `load`. So
	// the card (else the block) is placed again after each of those.
	let block: HTMLElement | undefined = $state();
	let arriving = untrack(() => startAdding || startEditId !== null);
	function arrive() {
		const card = block?.querySelector<HTMLElement>('[data-card]');
		if (!card) return block?.scrollIntoView?.();
		focusCard(card);
		reveal(card);
	}
	afterNavigate(() => {
		if (!arriving) return;
		arriving = false;
		setTimeout(arrive);
	});
	onMount(() => {
		if (!arriving) return;
		if (!panel) block?.scrollIntoView?.();
		if (document.readyState === 'complete') return;
		const onload = () => setTimeout(arrive);
		window.addEventListener('load', onload, { once: true });
		return () => window.removeEventListener('load', onload);
	});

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

{#snippet cards()}
	{#if panel}
		<PhoneCard
			card={panel}
			{origin}
			qrParams={params}
			onchange={(from, to) => {
				if (panel === from) panel = to;
			}}
			onsaved={(what) => (what === 'add' ? onadded : onedited)?.()}
			onbusy={(busy) => (adding = busy)}
			onqrsaved={(p) => (params = p)}
		/>
	{/if}
{/snippet}

<div class="blk" id="phone" bind:this={block}>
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
						<tr class:km-open={openPhone === p}>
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
									<button type="button" class="abtn" disabled={adding} onclick={() => openSetup(p)}
										>Setup</button
									>
								{/if}
								<button type="button" class="abtn" disabled={adding} onclick={() => openEdit(p)}
									>Edit</button
								>
							</td>
						</tr>
						{#if openPhone === p}
							<CardRow colspan={5}>{@render cards()}</CardRow>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
	{/if}

	{#if !openPhone}
		{@render cards()}
	{/if}

	{#if !panel || panel.kind === 'qr'}
		<div class="acts starts">
			<button
				type="button"
				class="btn btn-accent"
				data-testid="phone-open"
				disabled={adding}
				onclick={() => (panel = { kind: 'add' })}>Add a phone</button
			>
			{#if !panel}
				<button
					type="button"
					class="btn btn-ghost"
					disabled={adding}
					onclick={() => (panel = { kind: 'qr' })}>QR settings</button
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
		color: var(--km-warn-text);
		background: var(--km-wash-amber-135);
	}
	.starts {
		margin-top: 14px;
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
	}
</style>
