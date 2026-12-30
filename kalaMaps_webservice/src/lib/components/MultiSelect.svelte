<script context="module" lang="ts">
	// aria-controls needs a real id. A counter, not a random string: the editor only ever
	// mounts client-side (rows start collapsed), so there is no SSR value to mismatch.
	let seq = 0;

	export type Id = string | number;
	export interface Item {
		id: Id;
		label: string;
		/** Dim secondary text beside the label (a device's "#id", a card row's key). */
		hint?: string;
		/** Hide the hint unless "Show internal names" is on (settings.css .internal). */
		hintInternal?: boolean;
		/** Dimmed, shown with the `tag` beside it (a device disabled in Traccar). */
		off?: boolean;
		tag?: string;
	}
</script>

<script lang="ts">
	import { createEventDispatcher, onDestroy, tick } from 'svelte';

	const listId = `ms-${++seq}`;
	// Fired on every selection change so the owner can persist it. Traccar's LinkField
	// writes each permission the moment it is ticked; the owner debounces this.
	const dispatch = createEventDispatcher<{ change: Id[] }>();

	// The shared menu logic of the device picker and the Device card rows picker: chips for
	// the chosen items in the order chosen, a panel with a filter, All/None on the filtered
	// list, checkable options and the keyboard. What an item is stays with the owner.
	export let items: Item[] = [];
	export let selected: Id[] = [];
	// Hidden inputs named this carry the selection in a form; empty = no inputs.
	export let name = '';
	export let disabled = false; // admins hold every device, so the picker goes inert
	// What the empty field says: on a job, no device chosen means all of them.
	export let placeholder = 'Nothing chosen, click to add';
	export let filterPlaceholder = 'Filter';
	export let noun = 'item';
	// One choice instead of many: picking replaces it and closes, and it cannot be removed.
	export let single = false;
	// A chosen id the list does not (or no longer) have.
	export let fallback: (id: Id) => Item = (id) => ({ id, label: String(id) });
	// Returns the id for filter text typed as an item the list lacks, or null for none.
	// Set = the panel offers "Add <text>" when no item has that id.
	export let custom: ((text: string) => Id | null) | null = null;

	// The selection lives HERE, in a Set, not in DOM checkbox state. That is the whole
	// point: form.reset() (and Svelte's property-only value/checked writes, which leave
	// defaultChecked false) can wipe rendered checkboxes without the component ever
	// hearing about it. Hidden inputs re-rendered from this Set cannot drift — and the
	// server action reads the plain `deviceIds` values.
	// Seeded once: after a save the reloaded row equals what we just posted, so
	// re-syncing from the prop would only ever risk clobbering an in-progress edit.
	let sel = new Set<Id>(selected);

	let open = false;
	let panelStyle = '';
	let filter = '';
	let hi = 0; // highlighted option, index into `filtered`
	let root: HTMLDivElement;
	let filterEl: HTMLInputElement;
	let optEls: HTMLButtonElement[] = [];

	$: byId = new Map(items.map((d) => [d.id, d]));
	const itemOf = (id: Id): Item => byId.get(id) ?? fallback(id);
	// Insertion order = server order for the initial grants, appended for new ticks.
	$: selectedIds = [...sel];
	$: q = filter.trim().toLowerCase();
	// Match on label AND hint in one haystack, so "12" finds device #12 by number.
	$: filtered = q
		? items.filter((d) => `${d.label} ${d.hint ?? ''}`.toLowerCase().includes(q))
		: items;
	// The typed text as a new item, offered as the last option when nothing has that id.
	$: typed = custom && q ? custom(filter.trim()) : null;
	$: extra = typed !== null && !byId.has(typed) ? typed : null;
	$: optCount = filtered.length + (extra !== null ? 1 : 0);

	// A mutated Set is invisible to reactivity; a fresh one is unambiguously a new value,
	// where `sel = sel` relies on legacy safe-not-equal semantics still holding.
	function commit() {
		sel = new Set(sel);
		dispatch('change', [...sel]);
		// Chips wrapping onto a new line grow the field under the panel's anchor.
		if (open) void tick().then(reposition);
	}

	function toggleId(id: Id) {
		if (single) {
			sel = new Set([id]);
			commit();
			close();
			return;
		}
		if (sel.has(id)) sel.delete(id);
		else sel.add(id);
		commit();
	}

	// A typed id joins the end of the selection; the owner then lists it as an item.
	function addTyped() {
		if (extra === null) return;
		sel.add(extra);
		filter = '';
		hi = 0;
		commit();
	}

	function remove(id: Id) {
		sel.delete(id);
		commit();
	}

	// "All"/"None" act on the CURRENT FILTER, not the whole list — that is what makes a
	// large grant tractable: type "bus", press All, done.
	function allFiltered() {
		for (const d of filtered) sel.add(d.id);
		commit();
	}

	function noneFiltered() {
		for (const d of filtered) sel.delete(d.id);
		commit();
	}

	// Registered in the capture phase and gated on root.contains(): the very click that
	// opens the panel bubbles to window too, and without the containment test it would
	// close the panel it just opened.
	function onDocClick(e: MouseEvent) {
		if (root && !root.contains(e.target as Node)) close();
	}

	const PANEL_MAX = 360; // filter + header + the 300px option list
	const GAP = 4;

	// The panel is position:FIXED, not absolute. The editor sits inside .tscroll, whose
	// overflow-x:auto forces overflow-y to auto as well — overflow cannot be visible on
	// one axis only — so an absolutely positioned panel is clipped by that wrapper
	// whichever way it opens. Fixed takes it out of the clipping context entirely, and
	// we anchor it to the field's viewport rect by hand (what MUI's Autocomplete gets
	// from its popper). Anchoring by hand means re-reading the rect whenever anything
	// moves — see the scroll/resize listeners below.
	function place() {
		const r = root.getBoundingClientRect();
		const below = window.innerHeight - r.bottom - GAP;
		const above = r.top - GAP;
		// Downward unless it does not fit and upward has more room; if neither fits, the
		// larger side wins and max-height clamps the panel so the option list scrolls.
		const up = below < PANEL_MAX && above > below;
		const h = Math.min(PANEL_MAX, Math.max(up ? above : below, 140));
		const edge = up ? `bottom:${window.innerHeight - r.top + GAP}px` : `top:${r.bottom + GAP}px`;
		panelStyle = `left:${r.left}px;min-width:${r.width}px;max-height:${h}px;${edge}`;
	}

	function reposition() {
		if (open) place();
	}

	async function openPanel() {
		if (disabled || open) return;
		place();
		open = true;
		hi = 0;
		window.addEventListener('click', onDocClick, true);
		// Capture phase: the field's own scroll container is .tscroll, and scroll does not
		// bubble — without capture the panel would stay behind when the table pans.
		window.addEventListener('scroll', reposition, { capture: true, passive: true });
		window.addEventListener('resize', reposition);
		await tick();
		filterEl?.focus();
	}

	function close() {
		if (!open) return;
		open = false;
		filter = '';
		unlisten();
	}

	function unlisten() {
		// onDestroy also runs in server rendering, where there is no window.
		if (typeof window === 'undefined') return;
		window.removeEventListener('click', onDocClick, true);
		window.removeEventListener('scroll', reposition, true);
		window.removeEventListener('resize', reposition);
	}

	onDestroy(unlisten);

	function move(delta: number) {
		if (optCount === 0) return;
		hi = (hi + delta + optCount) % optCount;
		optEls[hi]?.scrollIntoView({ block: 'nearest' });
	}

	function onFilterKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			move(1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			move(-1);
		} else if (e.key === 'Enter') {
			// Unconditional preventDefault: this input sits inside the user-edit <form>,
			// where a bare Enter would submit the whole thing mid-pick.
			e.preventDefault();
			const d = filtered[hi];
			if (d) toggleId(d.id);
			else if (extra !== null && hi === filtered.length) addTyped();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
			root?.querySelector<HTMLElement>('.field')?.focus();
		} else if (e.key === 'Backspace' && !single && filter === '' && selectedIds.length > 0) {
			remove(selectedIds[selectedIds.length - 1]);
		}
	}

	function onTriggerKey(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
			e.preventDefault();
			openPanel();
		} else if (e.key === 'Escape' && open) {
			e.preventDefault();
			close();
		}
	}
</script>

<div class="dms" class:is-disabled={disabled} bind:this={root}>
	{#each selectedIds as id (id)}
		{#if name}<input type="hidden" {name} value={id} />{/if}
	{/each}

	<div
		class="field"
		role="combobox"
		aria-expanded={open}
		aria-controls={listId}
		aria-haspopup="listbox"
		aria-disabled={disabled}
		tabindex={disabled ? -1 : 0}
		on:click={openPanel}
		on:keydown={onTriggerKey}
	>
		{#if selectedIds.length === 0}
			<span class="placeholder">{placeholder}</span>
		{:else}
			{#each selectedIds as id (id)}
				<span class="chip" class:devoff={itemOf(id).off}>
					{itemOf(id).label}
					{#if itemOf(id).hint}
						<span class="chip-id" class:internal={itemOf(id).hintInternal}>{itemOf(id).hint}</span>
					{/if}
					{#if !disabled && !single}
						<button
							type="button"
							class="chip-x"
							title="Remove"
							aria-label={`Remove ${itemOf(id).label}`}
							on:click|stopPropagation={() => remove(id)}>×</button
						>
					{/if}
				</span>
			{/each}
		{/if}
	</div>

	{#if open}
		<div class="panel" style={panelStyle}>
			<input
				class="filter"
				type="text"
				placeholder={filterPlaceholder}
				autocomplete="off"
				bind:this={filterEl}
				bind:value={filter}
				on:input={() => (hi = 0)}
				on:keydown={onFilterKey}
			/>
			{#if !single}
				<div class="phead">
					<span class="count">{sel.size} of {items.length} selected</span>
					<span class="pacts">
						<button type="button" on:click={allFiltered}>All</button>
						<button type="button" on:click={noneFiltered}>None</button>
					</span>
				</div>
			{/if}
			<div class="opts km-scroll" id={listId} role="listbox" aria-multiselectable={!single}>
				{#each filtered as d, i (d.id)}
					<!-- Same key handler as the filter box: clicking an option focuses it, and
					     without this Escape and the arrows would go unheard from there. -->
					<button
						type="button"
						role="option"
						tabindex="-1"
						on:keydown={onFilterKey}
						class="opt"
						class:hi={i === hi}
						class:devoff={d.off}
						aria-selected={sel.has(d.id)}
						bind:this={optEls[i]}
						on:mousemove={() => (hi = i)}
						on:click={() => toggleId(d.id)}
					>
						<span class="tick" class:on={sel.has(d.id)} aria-hidden="true">✓</span>
						<span class="oname">{d.label}</span>
						{#if d.hint}<span class="oid" class:internal={d.hintInternal}>{d.hint}</span>{/if}
						{#if d.off && d.tag}<span class="otag">{d.tag}</span>{/if}
					</button>
				{/each}
				{#if extra !== null}
					<button
						type="button"
						role="option"
						tabindex="-1"
						on:keydown={onFilterKey}
						class="opt"
						class:hi={hi === filtered.length}
						aria-selected={false}
						bind:this={optEls[filtered.length]}
						on:mousemove={() => (hi = filtered.length)}
						on:click={addTyped}
					>
						<span class="tick plus" aria-hidden="true">+</span>
						<span class="oname">Add “{extra}”</span>
					</button>
				{:else if filtered.length === 0}
					<p class="empty">No {noun} matches “{filter}”</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.dms {
		position: relative;
	}

	.field {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
		min-height: 2.25rem;
		padding: 0.3rem 0.4rem;
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		background: var(--km-surface);
		cursor: pointer;
	}

	.field:focus,
	.field:hover {
		border-color: var(--km-accent);
		outline: none;
	}

	.is-disabled .field {
		cursor: not-allowed;
		opacity: 0.45;
	}

	.is-disabled .field:hover {
		border-color: var(--km-border);
	}

	.placeholder {
		font-size: 0.8125rem;
		color: var(--km-text-muted);
		padding: 0 0.15rem;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		padding: 0.1rem 0.2rem 0.1rem 0.45rem;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-xs);
		background: var(--km-surface-raised);
		color: var(--km-text-strong);
		font-size: 0.8125rem;
		line-height: 1.5;
		white-space: nowrap;
	}

	/* A device disabled in Traccar is still a grantable device — dim it rather than hide
	   it, so revoking access to a parked tracker is still possible from here. */
	.chip.devoff {
		opacity: 0.55;
		border-style: dashed;
	}

	.chip-id {
		color: var(--km-text-muted);
		font-variant-numeric: tabular-nums;
	}

	.chip-x {
		all: unset;
		cursor: pointer;
		padding: 0 0.25rem;
		border-radius: var(--km-r-xs);
		color: var(--km-text-muted);
		font-size: 0.9375rem;
		line-height: 1;
	}

	.chip-x:hover {
		background: var(--km-wash-red-15);
		color: var(--km-danger);
	}

	/* Fixed, so the .tscroll wrapper cannot clip it; left/top(or bottom)/min-width/
	   max-height all come from place() as inline styles. Opening it re-flows nothing.
	   z-index clears the page's row toast (20). */
	.panel {
		position: fixed;
		z-index: 30;
		max-width: 26rem;
		display: flex;
		flex-direction: column;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-md);
		background: var(--km-surface-raised);
		box-shadow: 0 8px 24px var(--km-shadow-50);
		overflow: hidden;
	}

	.filter {
		flex: 0 0 auto;
		margin: 0.4rem;
		padding: 0.35rem 0.45rem;
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		font-size: 0.8125rem;
	}

	.filter::placeholder {
		color: var(--km-text-muted);
	}

	.filter:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.phead {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0 0.4rem 0.4rem;
		border-bottom: 1px solid var(--km-divider);
	}

	.count {
		font-size: 0.75rem;
		color: var(--km-text-muted);
		font-variant-numeric: tabular-nums;
	}

	.pacts {
		display: flex;
		gap: 0.25rem;
	}

	.pacts button {
		padding: 0.15rem 0.5rem;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-xs);
		background: var(--km-surface);
		color: var(--km-text);
		font-size: 0.75rem;
		cursor: pointer;
	}

	.pacts button:hover {
		background: var(--km-cta);
		border-color: var(--km-cta-hover);
		color: var(--km-on-accent);
	}

	/* flex-shrinkable inside the panel's inline max-height: when neither side of the
	   field has room for the full panel, the list gives up the space, not the filter. */
	.opts {
		flex: 1 1 auto;
		min-height: 0;
		max-height: 300px;
		overflow-y: auto;
		padding: 0.25rem;
	}

	.opt {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		padding: 0.3rem 0.4rem;
		border: none;
		border-radius: var(--km-r-xs);
		background: none;
		color: var(--km-text);
		font-size: 0.8125rem;
		text-align: left;
		cursor: pointer;
	}

	/* Highlight follows the keyboard AND the pointer, so Enter always acts on the row the
	   eye is on — no second, competing hover style. */
	.opt.hi {
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
	}

	.opt.devoff .oname {
		opacity: 0.6;
	}

	.tick {
		flex: 0 0 auto;
		width: 1rem;
		height: 1rem;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-xs);
		background: var(--km-surface-sunk);
		font-size: 0.6875rem;
		line-height: 1;
		color: transparent;
	}

	.tick.plus {
		color: var(--km-text-muted);
	}

	.tick.on {
		background: var(--km-cta);
		border-color: var(--km-cta-hover);
		color: var(--km-on-accent);
	}

	.oname {
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.oid {
		flex: 0 0 auto;
		color: var(--km-text-muted);
		font-variant-numeric: tabular-nums;
	}

	.otag {
		flex: 0 0 auto;
		padding: 0 0.3rem;
		border: 1px solid var(--km-border-strong);
		border-radius: var(--km-r-xs);
		color: var(--km-text-muted);
		font-size: 0.6875rem;
	}

	.empty {
		margin: 0;
		padding: 0.5rem 0.4rem;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
</style>
