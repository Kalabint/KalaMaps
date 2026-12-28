<!--
  A modal sheet: from the foot on a phone, centred where there is width. A
  <dialog>, so Esc and focus are the browser's; the backdrop closes it, and the
  phone's back button through a history entry of its own. It styles the header
  (h4) and the .actions row of what is put into it, whose button.x closes it.
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack, type Snippet } from 'svelte';

	let {
		open,
		onclose,
		class: kind,
		labelledby,
		children
	}: {
		open: boolean;
		onclose: () => void;
		class: string;
		labelledby: string;
		children: Snippet;
	} = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	$effect(() => {
		if (!dialog) return;
		if (!open) {
			if (dialog.open) dialog.close();
			return;
		}
		if (dialog.open) return;
		dialog.showModal();
		// Not on a choice, where a focus ring reads as the one chosen.
		dialog.querySelector<HTMLElement>('.x')?.focus();
		// Untracked: the router's own state must not run this again.
		untrack(() => pushState('', {}));
		entry = true;
	});

	/** For a caller that is done with the sheet (bind:this). */
	export function close(): void {
		onclose();
		if (entry) {
			entry = false;
			history.back();
		}
	}

	/** The back button took the entry: close without going back a second time. */
	function onPopState(): void {
		if (!entry) return;
		entry = false;
		onclose();
	}
</script>

<svelte:window onpopstate={onPopState} />

<dialog
	bind:this={dialog}
	class="km-sheet {kind}"
	aria-labelledby={labelledby}
	oncancel={(e) => {
		e.preventDefault();
		close();
	}}
	onclick={(e) => {
		if (e.target === dialog || (e.target as Element).closest('.x')) close();
	}}
>
	{#if open}
		{@render children()}
	{/if}
</dialog>

<style>
	.km-sheet {
		margin: auto auto 0;
		width: 100%;
		max-height: calc(100dvh - 24px);
		box-sizing: border-box;
		padding: 0;
		border: 1px solid var(--km-divider-soft);
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		background: var(--km-surface-sunk);
		color: var(--km-text);
		box-shadow: 0 -6px 20px var(--km-shadow-45);
	}
	.km-sheet::backdrop {
		background: var(--km-backdrop);
	}
	@media (min-width: 700px) {
		.km-sheet {
			margin: auto;
			border-bottom: 1px solid var(--km-divider-soft);
			border-radius: 12px;
		}
	}
	/* :where() keeps the dialog out of the weight, so a sheet's own rules win. */
	:global {
		:where(.km-sheet) {
			header {
				display: flex;
				align-items: center;
				justify-content: space-between;
			}
			h4 {
				margin: 0;
				font-size: 15px;
				font-weight: 600;
				color: var(--km-text-strong);
			}
			.x {
				display: flex;
				padding: 6px;
				background: none;
				border: none;
				color: var(--km-text-5);
				cursor: pointer;
			}
			.actions {
				display: flex;
				gap: 8px;
			}
			.actions button {
				flex: 1;
				display: flex;
				align-items: center;
				justify-content: center;
				gap: var(--km-sheet-icon-gap, 8px);
				min-height: 44px;
				border: 1px solid var(--km-border-strong);
				border-radius: 8px;
				background: var(--km-surface-raised);
				color: var(--km-text);
				font: inherit;
				font-size: 14px;
				font-weight: 600;
				cursor: pointer;
			}
			.actions button.go {
				background: var(--km-primary-strong);
				border-color: var(--km-primary-strong);
				color: var(--km-on-accent);
			}
			.actions button:disabled {
				opacity: 0.5;
				cursor: default;
			}
			.actions .material-icons {
				font-size: 18px;
			}
		}
	}
</style>
