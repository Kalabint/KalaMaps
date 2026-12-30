<!--
  Dark, Auto, Bright: switches at once and is stored with the account. On the
  Preferences page and, `wide`, in the account popup.
-->
<script lang="ts">
	import { THEMES, type Theme } from '$lib/userPrefs';
	import { apiFetch } from '$lib/utils/settingsPage';

	let {
		value,
		wide = false,
		disabled = false,
		onresult
	}: {
		/** The stored choice. */
		value: Theme;
		/** Three equal parts over the whole width. */
		wide?: boolean;
		disabled?: boolean;
		/** Why storing failed; '' once it worked. */
		onresult?: (message: string) => void;
	} = $props();

	// Shown while it is being stored; a refused one falls back to the stored choice.
	let pending = $state<Theme | null>(null);
	const shown = $derived(pending ?? value);

	async function setTheme(t: Theme) {
		pending = t;
		try {
			// apiFetch refreshes the data, from which the root layout switches the page.
			const r = await apiFetch('PUT', '/api/user/prefs', { theme: t });
			onresult?.(r.message);
		} catch {
			onresult?.('Could not reach the server.');
		} finally {
			pending = null;
		}
	}
</script>

<div class="seg" class:wide role="group" aria-label="Colours">
	{#each THEMES as t (t.value)}
		<button
			type="button"
			class:on={shown === t.value}
			aria-pressed={shown === t.value}
			title={t.label}
			disabled={disabled || pending !== null}
			onclick={() => setTheme(t.value)}
		>
			{t.label.split(' ')[0]}
		</button>
	{/each}
</div>

<style>
	/* Both classes and the button: ahead of the settings pages' own .seg rules. */
	.seg.wide {
		flex: 1;
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0;
		padding: 0;
		background: none;
		border: 1px solid var(--km-border);
		border-radius: 4px;
		overflow: hidden;
	}
	.seg.wide button {
		border: none;
		border-radius: 0;
		background: none;
		padding: 7px 0;
		color: var(--km-text);
		font-family: inherit;
		font-size: 13px;
		font-weight: 400;
		cursor: pointer;
	}
	.seg.wide button + button {
		border-left: 1px solid var(--km-border);
	}
	.seg.wide button.on {
		background: var(--km-accent);
		color: var(--km-on-accent);
		font-weight: 600;
	}
</style>
