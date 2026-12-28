<!--
  The Phones block of Connections: the card to add one (PhoneCard) and the QR settings, the
  auto-register switch and the generic addresses for a manual setup. The phones themselves
  are listed, edited and set up on Devices.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { DEFAULT_QR_PARAMS, type QrParams } from '$lib/shared/phoneQr';
	import { phoneSetup, errorOf } from './phoneSetup';
	import PhoneCard, { focusCard, type CardState } from '../PhoneCard.svelte';
	import { reveal } from '../reveal';
	import CopyField from './CopyField.svelte';

	let {
		origin,
		autoRegister = false,
		phoneCount = 0,
		qrParams = DEFAULT_QR_PARAMS,
		startAdding = false,
		onadded
	}: {
		origin: string;
		autoRegister?: boolean;
		phoneCount?: number;
		/** The saved osmand.qr_params every QR is built from. */
		qrParams?: QrParams;
		/** Open the add panel at once (?guide=phone). */
		startAdding?: boolean;
		/** After a phone is added: reload the page data, so the count follows. */
		onadded?: () => void;
	} = $props();

	let setup = $derived(phoneSetup(origin));

	// One card at a time.
	let panel = $state<CardState | null>(untrack(() => (startAdding ? { kind: 'add' } : null)));
	// Saved QR settings stay for the next card.
	let params = $state<QrParams>(untrack(() => qrParams));
	/** A save is on its way: the buttons wait for it. */
	let adding = $state(false);

	// Arriving by ?guide=phone. The router resets focus and scrolls from a timer after this
	// has mounted, and a full load can scroll as late as `load`: the card is placed again
	// after each of those.
	let block: HTMLElement | undefined = $state();
	let arriving = untrack(() => startAdding);
	function arrive() {
		const card = block?.querySelector<HTMLElement>('[data-card]');
		if (!card) return;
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

<div class="blk" id="phone" bind:this={block}>
	<div class="blk-head">
		<div class="lhs">
			<h4>Phones</h4>
			<span class="src">km_devices · source osmand</span>
		</div>
	</div>
	<p class="blk-desc">
		Phones that send positions straight to KalaMaps over the OsmAnd protocol (Traccar Client,
		OsmAnd).
	</p>

	<p class="blk-desc" data-testid="phone-count">
		{phoneCount} phone{phoneCount === 1 ? '' : 's'}, listed under
		<a href="/settings/devices">Devices</a>.
	</p>

	{#if panel}
		<PhoneCard
			card={panel}
			{origin}
			qrParams={params}
			onchange={(from, to) => {
				if (panel === from) panel = to;
			}}
			onsaved={() => onadded?.()}
			onbusy={(busy) => (adding = busy)}
			onqrsaved={(p) => (params = p)}
		/>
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
	.blk-desc a {
		color: inherit;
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
</style>
