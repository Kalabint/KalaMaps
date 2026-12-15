<!--
  The open askConfirm() question as a modal <dialog>: Esc, the Cancel button and a
  click on the backdrop cancel. Cancel has the focus, so Enter never confirms by
  accident. With holdSeconds the confirm button counts down before it can be used.
-->
<script lang="ts">
	import { openQuestion, type OpenQuestion } from './store';

	let dialog: HTMLDialogElement | undefined = $state();
	let left = $state(0);

	const q = $derived($openQuestion);

	$effect(() => {
		const current: OpenQuestion | null = q;
		if (!dialog) return;
		if (!current) {
			if (dialog.open) dialog.close();
			return;
		}
		if (!dialog.open) dialog.showModal();
		const until = performance.now() + (current.holdSeconds ?? 0) * 1000;
		const tick = () => (left = Math.max(0, Math.ceil((until - performance.now()) / 1000)));
		tick();
		const timer = setInterval(tick, 200);
		return () => clearInterval(timer);
	});

	function onCancel(e: Event) {
		e.preventDefault();
		q?.answer(false);
	}

	function onBackdrop(e: MouseEvent) {
		if (e.target === dialog) q?.answer(false);
	}
</script>

<dialog
	bind:this={dialog}
	class="km-confirm"
	aria-labelledby="km-confirm-title"
	oncancel={onCancel}
	onclick={onBackdrop}
>
	{#if q}
		<h4 id="km-confirm-title">{q.title}</h4>
		<p>{q.body}</p>
		{#if q.links?.length}
			<div class="links">
				{#each q.links as l (l.href)}<a href={l.href}>{l.label}</a>{/each}
			</div>
		{/if}
		<div class="actions">
			<!-- svelte-ignore a11y_autofocus -->
			<button type="button" class="cancel" autofocus onclick={() => q?.answer(false)}>Cancel</button
			>
			<button
				type="button"
				class="ok"
				class:danger={q.danger}
				disabled={left > 0}
				onclick={() => q?.answer(true)}>{q.confirm}{left > 0 ? ` (${left})` : ''}</button
			>
		</div>
	{/if}
</dialog>

<style>
	.km-confirm {
		/* The app's reset zeroes margins; auto is what centres a modal dialog. */
		margin: auto;
		width: min(440px, calc(100vw - 32px));
		box-sizing: border-box;
		padding: 18px 20px 16px;
		border: 1px solid #555;
		border-radius: 8px;
		background: #2a2a2a;
		color: #eee;
		box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5);
	}
	.km-confirm::backdrop {
		background: rgba(0, 0, 0, 0.55);
	}
	h4 {
		margin: 0 0 8px;
		font-size: 15px;
		font-weight: 600;
		color: #fff;
	}
	p {
		margin: 0 0 16px;
		font-size: 13.5px;
		line-height: 1.45;
		color: #ccc;
		white-space: pre-line;
	}
	/* The question's own links (e.g. the export downloads of a delete), above the buttons. */
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 0 0 16px;
	}
	.links a {
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		padding: 7px 14px;
		border-radius: 6px;
		border: 1px solid #555;
		background: #3a3a3a;
		color: #eee;
		text-decoration: none;
	}
	.links a:hover {
		border-color: #777;
		color: #fff;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	button {
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		padding: 7px 14px;
		border-radius: 6px;
		border: 1px solid #555;
		cursor: pointer;
	}
	.cancel {
		background: #3a3a3a;
		color: #eee;
	}
	.ok {
		min-width: 9.5em;
		background: #4caf50;
		border-color: #4caf50;
		color: #fff;
		font-variant-numeric: tabular-nums;
	}
	.ok.danger {
		background: #c62828;
		border-color: #c62828;
	}
	.ok:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
