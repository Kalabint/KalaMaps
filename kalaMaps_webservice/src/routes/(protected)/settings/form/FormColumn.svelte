<!--
  The column of a settings form (the page of a device, of a user): its parts, the note
  under them (`.note`), Cancel and Save (`.buttons`).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<div class="form">{@render children()}</div>

<style>
	.form {
		max-width: 440px;
		margin: 0 auto;
	}
	.form :global(.note) {
		--ff-ground: var(--km-ground);
		margin-top: 20px;
	}
	.form :global(.buttons) {
		display: flex;
		justify-content: space-evenly;
		margin-top: 16px;
	}
	.form :global(.buttons .btn) {
		flex-basis: 33%;
		justify-content: center;
		min-height: 44px;
	}
	.form :global(.buttons .btn:disabled) {
		opacity: 0.5;
	}
</style>
