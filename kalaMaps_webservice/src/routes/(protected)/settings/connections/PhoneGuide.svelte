<script lang="ts">
	import { phoneSetup } from './phoneSetup';

	export let origin: string;
	export let autoRegister: boolean;

	$: setup = phoneSetup(origin);

	let copied = '';
	async function copy(key: string, text: string) {
		try {
			await navigator.clipboard.writeText(text);
			copied = key;
			setTimeout(() => (copied = ''), 1500);
		} catch {
			/* clipboard unavailable (plain http): the text is selectable */
		}
	}
</script>

<section class="phone" id="phone">
	<h2>Phones (OsmAnd protocol)</h2>
	<dl>
		<dt>Receiver URL</dt>
		<dd>
			<code data-testid="phone-url">{setup.url}</code>
			<button type="button" on:click={() => copy('url', setup.url)}
				>{copied === 'url' ? 'Copied' : 'Copy'}</button
			>
		</dd>
		<dt>Traccar Client</dt>
		<dd>Server URL: the receiver URL above.</dd>
		<dt>OsmAnd</dt>
		<dd>
			Trip recording, online tracking, web address:
			<code data-testid="phone-osmand">{setup.osmand}</code>
			<button type="button" on:click={() => copy('osmand', setup.osmand)}
				>{copied === 'osmand' ? 'Copied' : 'Copy'}</button
			>
		</dd>
	</dl>
	<p data-testid="phone-next">
		{#if autoRegister}
			A phone appears under <a href="/settings/devices">Settings &gt; Devices</a> as disabled after its
			first fix. Enable it there.
		{:else}
			Auto-registration is off on this server: unknown ids are refused. Add the device on
			<a href="/settings/devices">Settings &gt; Devices</a> first.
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
