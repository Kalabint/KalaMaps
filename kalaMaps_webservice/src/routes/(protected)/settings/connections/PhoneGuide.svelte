<script lang="ts">
	import { phoneSetup } from './phoneSetup';

	export let origin: string;
	export let autoRegister: boolean;

	$: setup = phoneSetup(origin);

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
	<dl>
		<dt>Receiver URL</dt>
		<dd>
			<code data-testid="phone-url" bind:this={boxes.url}>{setup.url}</code>
			<button type="button" on:click={() => copy('url', setup.url)}>{label('url', copied)}</button>
		</dd>
		<dt>Traccar Client</dt>
		<dd>Server URL: the receiver URL above.</dd>
		<dt>OsmAnd</dt>
		<dd>
			Trip recording, online tracking, web address:
			<code data-testid="phone-osmand" bind:this={boxes.osmand}>{setup.osmand}</code>
			<button type="button" on:click={() => copy('osmand', setup.osmand)}
				>{label('osmand', copied)}</button
			>
		</dd>
	</dl>
	<p data-testid="phone-next">
		{#if autoRegister}
			A phone appears under <a href="/settings/devices">Settings &gt; Devices</a> as disabled after its
			first fix. Enable it there.
		{:else}
			Auto-registration is off on this server (OSMAND_AUTO_REGISTER): phones cannot add themselves.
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
</style>
