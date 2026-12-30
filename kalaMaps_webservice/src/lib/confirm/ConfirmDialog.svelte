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
		{#if q.items}
			{#if q.linksTitle}<span class="links-title">{q.linksTitle}</span>{/if}
			<ul class="km-scroll">
				{#each q.items as item, i (i)}
					<li>
						<span>{item.label}</span>
						{#if item.links}
							<span class="item-links">
								{#each item.links as l (l.href)}<a href={l.href}>{l.label}</a>{/each}
							</span>
						{/if}
						{#await item.note then note}
							{#if note}<small>{note}</small>{/if}
						{/await}
					</li>
				{/each}
			</ul>
		{/if}
		<p>{q.body}</p>
		{#if q.links?.length}
			<div class="links">
				{#if q.linksTitle}<span class="links-title">{q.linksTitle}</span>{/if}
				{#each q.links as l (l.href)}<a href={l.href}>{l.label}</a>{/each}
			</div>
		{/if}
		{#await q.note then note}
			{#if note}<p class="note">{note}</p>{/if}
		{/await}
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
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		background: var(--km-surface);
		color: var(--km-text);
		box-shadow: 0 8px 28px var(--km-shadow-50);
	}
	.km-confirm::backdrop {
		background: var(--km-backdrop);
	}
	h4 {
		margin: 0 0 8px;
		font-size: 15px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	p {
		margin: 0 0 16px;
		font-size: 13.5px;
		line-height: 1.45;
		color: var(--km-text-3);
		white-space: pre-line;
	}
	ul {
		max-height: min(40vh, 280px);
		max-height: min(40dvh, 280px);
		overflow-y: auto;
		margin: 0 0 12px;
		padding: 0 10px;
		list-style: none;
		font-size: 13px;
		border: 1px solid var(--km-border);
		border-radius: 6px;
	}
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		column-gap: 12px;
		min-height: 30px;
		overflow-wrap: anywhere;
	}
	li + li {
		border-top: 1px solid var(--km-divider-soft);
	}
	.item-links {
		display: inline-flex;
		align-self: stretch;
		gap: 8px;
	}
	li a {
		display: inline-flex;
		align-items: center;
		min-height: 30px;
		padding: 0 6px;
		color: var(--km-accent);
	}
	small,
	.note {
		font-size: 12px;
		line-height: 1.4;
		color: var(--km-text-3);
	}
	small {
		flex-basis: 100%;
		padding-bottom: 6px;
	}
	.note {
		margin: -8px 0 16px;
	}
	.links-title {
		align-self: center;
		font-size: 13px;
		color: var(--km-text-3);
	}
	ul + p {
		margin-top: 0;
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
		border: 1px solid var(--km-border-strong);
		background: var(--km-surface-raised);
		color: var(--km-text);
		text-decoration: none;
	}
	.links a:hover {
		border-color: var(--km-border-loud);
		color: var(--km-text-strong);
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
		border: 1px solid var(--km-border-strong);
		cursor: pointer;
	}
	.cancel {
		background: var(--km-surface-raised);
		color: var(--km-text);
	}
	.ok {
		min-width: 9.5em;
		background: var(--km-cta);
		border-color: var(--km-cta);
		color: var(--km-on-accent);
		font-variant-numeric: tabular-nums;
	}
	.ok.danger {
		background: var(--km-danger-fill);
		border-color: var(--km-danger-fill);
	}
	.ok:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	@media (max-width: 1023px) {
		li {
			/* the line between two is part of the box */
			min-height: 45px;
		}
		li a {
			min-height: 44px;
		}
		.links a {
			display: inline-flex;
			align-items: center;
			min-height: 44px;
			box-sizing: border-box;
		}
		.actions button {
			min-height: 44px;
		}
	}
</style>
