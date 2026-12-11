<script lang="ts">
	import { onMount } from 'svelte';
	import { renderSVG } from 'uqr';
	import { phoneSetup, phoneQrUrl, generatePhoneId } from './phoneSetup';

	export let origin: string;
	export let autoRegister: boolean;

	$: setup = phoneSetup(origin);

	// Add a phone: the admin names it and picks its identifier (generated, or the phone's own).
	let name = '';
	let uniqueId = '';
	let adding = false;
	let addError = '';
	let created: { name: string; uniqueId: string } | null = null;
	$: createdSetup = created ? phoneSetup(origin, created.uniqueId) : null;
	// Generated here from our own string (the id is validated server-side to [A-Za-z0-9._-]).
	$: qrSvg = created
		? renderSVG(phoneQrUrl(origin, created.uniqueId), { border: 4, ecc: 'M' })
		: '';
	onMount(() => (uniqueId = generatePhoneId()));

	async function errorOf(res: Response): Promise<string> {
		return res
			.json()
			.then((e) => e?.message ?? e?.error)
			.catch(() => null)
			.then((m) => m ?? `${res.status} ${res.statusText}`);
	}

	async function addPhone() {
		adding = true;
		addError = '';
		created = null; // a failed add must not leave the previous phone's panel and QR
		try {
			const res = await fetch('/api/devices/phone', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, uniqueId: uniqueId.trim() })
			});
			if (!res.ok) {
				addError = await errorOf(res);
				return;
			}
			created = { name: name.trim(), uniqueId: uniqueId.trim() };
			name = '';
			uniqueId = generatePhoneId();
		} catch {
			addError = 'The request failed.';
		} finally {
			adding = false;
		}
	}

	let toggleError = '';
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
			box.checked = autoRegister = !on; // the checkbox follows the stored state
		}
	}

	let copied = '';
	const boxes: Record<string, HTMLElement> = {};
	function select(el: HTMLElement) {
		const sel = window.getSelection();
		const r = document.createRange();
		r.selectNodeContents(el);
		sel?.removeAllRanges();
		sel?.addRange(r);
	}
	// navigator.clipboard needs a secure context; on plain http (a LAN address) fall back
	// to selecting the text and execCommand, and ask for Ctrl+C if that fails too.
	async function copy(key: string, text: string) {
		let ok = false;
		try {
			await navigator.clipboard.writeText(text);
			ok = true;
		} catch {
			select(boxes[key]);
			try {
				ok = document.execCommand('copy');
			} catch {
				ok = false;
			}
		}
		copied = ok ? key : `${key}!`;
		if (ok) setTimeout(() => (copied = ''), 1500);
	}
	const label = (key: string, c: string) =>
		c === key ? 'Copied' : c === `${key}!` ? 'Press Ctrl+C' : 'Copy';
</script>

<section class="phone" id="phone">
	<h2>Phones (OsmAnd protocol)</h2>
	<form class="add" on:submit|preventDefault={addPhone}>
		<label>Name <input data-testid="phone-name" bind:value={name} maxlength="100" required /></label
		>
		<label
			>Identifier
			<input
				data-testid="phone-uid"
				bind:value={uniqueId}
				maxlength="64"
				pattern="[A-Za-z0-9._\-]+"
				required
			/></label
		>
		<button
			type="button"
			data-testid="phone-generate"
			on:click={() => (uniqueId = generatePhoneId())}>Generate</button
		>
		<button type="submit" data-testid="phone-add" disabled={adding}>Add a phone</button>
		{#if addError}<span class="err" data-testid="phone-add-error">{addError}</span>{/if}
	</form>
	{#if created && createdSetup}
		<dl data-testid="phone-created">
			<dt>{created.name}</dt>
			<dd>Added and enabled. Traccar Client: server URL and device identifier</dd>
			<dd>
				<code data-testid="phone-created-url" bind:this={boxes.curl}>{createdSetup.url}</code>
				<button type="button" on:click={() => copy('curl', createdSetup.url)}
					>{label('curl', copied)}</button
				>
				<code data-testid="phone-created-uid" bind:this={boxes.cuid}>{created.uniqueId}</code>
				<button type="button" on:click={() => copy('cuid', created?.uniqueId ?? '')}
					>{label('cuid', copied)}</button
				>
			</dd>
			<dd>Traccar Client: scan this</dd>
			<dd>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- uqr output for our own validated string -->
				<div class="qr" data-testid="phone-qr">{@html qrSvg}</div>
			</dd>
			<dd>
				OsmAnd, web address:
				<code data-testid="phone-created-osmand" bind:this={boxes.cosmand}
					>{createdSetup.osmand}</code
				>
				<button type="button" on:click={() => copy('cosmand', createdSetup.osmand)}
					>{label('cosmand', copied)}</button
				>
			</dd>
		</dl>
	{/if}
	<dl>
		<dt>Receiver URL</dt>
		<dd>
			<code data-testid="phone-url" bind:this={boxes.url}>{setup.url}</code>
			<button type="button" on:click={() => copy('url', setup.url)}>{label('url', copied)}</button>
		</dd>
		<dt>Traccar Client</dt>
		<dd>Server URL: the receiver URL above. Device identifier: the phone's id.</dd>
		<dt>OsmAnd</dt>
		<dd>
			Trip recording, online tracking, web address:
			<code data-testid="phone-osmand" bind:this={boxes.osmand}>{setup.osmand}</code>
			<button type="button" on:click={() => copy('osmand', setup.osmand)}
				>{label('osmand', copied)}</button
			>
		</dd>
	</dl>
	<label class="flag">
		<input
			type="checkbox"
			data-testid="phone-flag"
			checked={autoRegister}
			on:change={(e) => setAutoRegister(e.currentTarget)}
		/>
		Let unknown phones register (pending until you enable them)
	</label>
	{#if toggleError}<span class="err">{toggleError}</span>{/if}
	<p data-testid="phone-next">
		{#if autoRegister}
			An unknown phone appears under <a href="/settings/devices">Settings &gt; Devices</a> as pending
			after its first fix. Enable it there, or Dismiss it.
		{:else}
			Phones must be added here; an unknown identifier is refused.
		{/if}
	</p>
</section>

<style>
	.phone {
		margin-top: 1.5rem;
	}
	dl {
		margin: 0;
	}
	dt {
		font-weight: 600;
		margin-top: 0.6rem;
	}
	dd {
		margin: 0.2rem 0 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	code {
		display: block;
		max-width: 100%;
		overflow-wrap: anywhere;
		padding: 0.35rem 0.5rem;
		border-radius: 6px;
		background: rgba(128, 128, 128, 0.15);
		font-size: 0.8rem;
	}
	button {
		width: auto;
		margin: 0;
		padding: 0.25rem 0.7rem;
	}
	p {
		font-size: 0.9rem;
	}
	.add {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.5rem;
	}
	.add label {
		display: flex;
		flex-direction: column;
		font-size: 0.85rem;
	}
	.qr {
		width: 220px;
		max-width: 100%;
		background: #fff;
	}
	.qr :global(svg) {
		display: block;
		width: 100%;
		height: auto;
	}
	.flag {
		display: block;
		margin-top: 0.8rem;
		font-size: 0.9rem;
	}
	.err {
		color: var(--km-danger, #d9534f);
		font-size: 0.85rem;
	}
</style>
