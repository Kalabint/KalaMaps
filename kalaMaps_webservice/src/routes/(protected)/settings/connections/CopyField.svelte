<!-- A labelled value in a code box with a Copy button (.abtn: connections.css). -->
<script lang="ts">
	let { label, value, testid }: { label: string; value: string; testid?: string } = $props();

	let box: HTMLElement | undefined = $state();
	let copied = $state<'' | 'ok' | 'fail'>('');

	function select(el: HTMLElement) {
		const sel = window.getSelection();
		const r = document.createRange();
		r.selectNodeContents(el);
		sel?.removeAllRanges();
		sel?.addRange(r);
	}
	// navigator.clipboard needs a secure context; on plain http (a LAN address) fall back
	// to selecting the text and execCommand, and ask for Ctrl+C if that fails too.
	async function copy() {
		let ok = false;
		try {
			await navigator.clipboard.writeText(value);
			ok = true;
		} catch {
			if (box) select(box);
			try {
				ok = document.execCommand('copy');
			} catch {
				ok = false;
			}
		}
		copied = ok ? 'ok' : 'fail';
		if (ok) setTimeout(() => (copied = ''), 1500);
	}
</script>

<div class="copy-field">
	<span class="cf-label">{label}</span>
	<div class="cf-row">
		<code bind:this={box} data-testid={testid}>{value}</code>
		<button type="button" class="abtn" onclick={copy}
			>{copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Press Ctrl+C' : 'Copy'}</button
		>
	</div>
</div>

<style>
	.copy-field {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		min-width: 0;
	}
	.cf-label {
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.cf-row {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		min-width: 0;
	}
	/* .cf-row in the selector: it must outrank settings.css' inline-code rule. */
	.cf-row code {
		flex: 1 1 auto;
		min-width: 0;
		padding: 0.45rem 0.6rem;
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		font-size: 0.8125rem;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.cf-row .abtn {
		flex: 0 0 auto;
		padding-top: 0.4rem;
		padding-bottom: 0.4rem;
	}
</style>
