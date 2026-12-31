<!-- What did not load, in one line where it would be, and the button that asks again. -->
<script lang="ts">
	let { message, onretry }: { message?: string; onretry: () => void } = $props();
</script>

{#if message}
	<p role="alert">{message}</p>
{/if}
<button type="button" onclick={onretry}>
	<span class="material-icons">refresh</span>Try again
</button>

<style>
	p {
		margin: 0;
		padding: 6px 10px 0;
		color: var(--km-text-muted);
		font-size: 13px;
	}
	button {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: 44px;
		padding: 0 10px;
		background: none;
		border: none;
		color: var(--km-text-muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
</style>
