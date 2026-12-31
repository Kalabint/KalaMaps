<!--
  A field of a settings form: outlined, its label in the border. A line of text, a text
  that grows with what is typed, or a choice whose options carry an icon.
-->
<script module lang="ts">
	export interface Option {
		value: string;
		label: string;
		icon: string;
	}
</script>

<script lang="ts">
	let {
		label,
		value = $bindable(''),
		kind = 'text',
		options = [],
		disabled = false,
		help = '',
		maxlength,
		type = 'text',
		name
	}: {
		label: string;
		value?: string;
		kind?: 'text' | 'multiline' | 'choice';
		options?: Option[];
		disabled?: boolean;
		help?: string;
		maxlength?: number;
		type?: 'text' | 'tel' | 'password';
		/** For a form that is posted as it stands. */
		name?: string;
	} = $props();

	const id = $props.id();
	let open = $state(false);
	let chosen = $derived(options.find((o) => o.value === value));
	/** A choice always shows what is chosen, so its label stays in the border. */
	let up = $derived(kind === 'choice' || value !== '');

	function grow(el: HTMLTextAreaElement, _text: string) {
		const fit = () => {
			el.style.height = 'auto';
			el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
		};
		fit();
		return { update: fit };
	}
	function pick(v: string) {
		value = v;
		open = false;
	}
	function left(e: FocusEvent) {
		if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) open = false;
	}
</script>

<div class="ff">
	<div class="ff-frame" class:up onfocusout={left}>
		{#if kind === 'choice'}
			<button
				type="button"
				{id}
				class="box choice"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-labelledby="{id}-label {id}"
				{disabled}
				onclick={() => (open = !open)}
				onkeydown={(e) => e.key === 'Escape' && (open = false)}
			>
				{#if chosen}<span class="material-icons">{chosen.icon}</span>{chosen.label}{/if}
				<span class="material-icons arrow" aria-hidden="true">arrow_drop_down</span>
			</button>
		{:else if kind === 'multiline'}
			<textarea {id} {name} class="box" rows="2" {maxlength} {disabled} bind:value use:grow={value}
			></textarea>
		{:else}
			<input
				{id}
				{name}
				class="box"
				{type}
				{maxlength}
				{disabled}
				bind:value
				autocomplete={type === 'password' ? 'new-password' : 'off'}
			/>
		{/if}
		<label id="{id}-label" for={id}>{label}</label>
		{#if open}
			<div class="options km-scroll" role="listbox" aria-label={label}>
				{#each options as o (o.value)}
					<button
						type="button"
						role="option"
						aria-selected={o.value === value}
						onclick={() => pick(o.value)}
						onkeydown={(e) => e.key === 'Escape' && (open = false)}
					>
						<span class="material-icons">{o.icon}</span>{o.label}
					</button>
				{/each}
			</div>
		{/if}
	</div>
	{#if help}<div class="help">{help}</div>{/if}
</div>

<style>
	.ff-frame {
		position: relative;
	}
	.box {
		display: block;
		width: 100%;
		min-height: 46px;
		box-sizing: border-box;
		padding: 11px 12px;
		background: transparent;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-sm);
		color: var(--km-text-strong);
		font: inherit;
		/* 16 px: a phone browser zooms into a smaller field. */
		font-size: 16px;
		line-height: 22px;
	}
	textarea.box {
		resize: none;
		overflow: hidden;
	}
	.box:focus {
		border-color: var(--km-accent);
		outline: none;
	}
	.box:disabled {
		color: var(--km-text-muted);
		border-color: var(--km-border);
	}
	label {
		position: absolute;
		top: 23px;
		left: 8px;
		margin: 0;
		padding: 0 4px;
		transform: translateY(-50%);
		color: var(--km-text-muted);
		font-size: 15px;
		pointer-events: none;
	}
	.up label,
	.ff-frame:focus-within label {
		top: 0;
		font-size: 12px;
		line-height: 14px;
		background: var(--ff-ground, var(--km-surface));
	}
	.choice {
		display: flex;
		align-items: center;
		gap: 10px;
		text-align: left;
		cursor: pointer;
	}
	.choice .arrow {
		margin-left: auto;
	}
	.material-icons {
		font-size: 20px;
	}
	.options {
		max-height: 264px;
		margin-top: 4px;
		overflow-y: auto;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
	}
	.options button {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-height: 44px;
		padding: 0 12px;
		border: 0;
		background: transparent;
		color: var(--km-text-strong);
		font: inherit;
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.options button:hover,
	.options [aria-selected='true'] {
		background: var(--km-tint-10);
	}
	.help {
		margin: 4px 12px 0;
		font-size: 12px;
		line-height: 1.4;
		color: var(--km-text-muted);
	}
</style>
