<!--
  "Tell me when" for one device, on its card: silence and battery. Arriving and
  leaving are made on a place's sheet.
-->
<script lang="ts">
	import {
		changeRule,
		keepTarget,
		makeRule,
		messageRules,
		preferredTarget
	} from '$lib/stores/messageRules';
	import { HOURS_DEFAULT, PERCENT_DEFAULT } from '$lib/utils/messages';

	let { serverId, deviceId }: { serverId: string; deviceId: number } = $props();

	const KINDS = [
		{
			kind: 'silent',
			field: 'hours',
			label: 'Silent for',
			unit: 'h',
			choices: [1, 3, 6, 12, 24, 48],
			def: HOURS_DEFAULT
		},
		{
			kind: 'battery',
			field: 'percent',
			label: 'Battery below',
			unit: '%',
			choices: [10, 20, 30, 50],
			def: PERCENT_DEFAULT
		}
	] as const;

	/** Values picked before the rule exists. */
	let picked = $state<{ silent?: number; battery?: number }>({});
	let target = $state<number | null>(null);
	let busy = $state(false);
	let err = $state('');

	const targets = $derived($messageRules?.targets ?? []);
	const mine = $derived(
		($messageRules?.rules ?? []).filter((r) => r.serverId === serverId && r.deviceId === deviceId)
	);
	const rule = (kind: string) => mine.find((r) => r.kind === kind);
	const chosen = $derived(
		target ??
			mine.find((r) => r.placeId === null && r.enabled)?.targetId ??
			preferredTarget(targets)
	);

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		err = '';
		try {
			await what();
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		}
		busy = false;
	}

	type Kind = (typeof KINDS)[number];
	const value = (k: Kind) => picked[k.kind] ?? rule(k.kind)?.[k.field] ?? k.def;
	/** A number set elsewhere is offered beside the usual ones. */
	const choices = (k: Kind) =>
		[...new Set([...k.choices, value(k)])].sort((a, b) => a - b) as number[];

	function toggle(k: Kind): void {
		const held = rule(k.kind);
		if (held?.enabled) void act(() => changeRule(held.id, { enabled: false }));
		else if (chosen !== null) {
			const t = chosen;
			const v = value(k);
			void act(() => makeRule({ serverId, deviceId, kind: k.kind, targetId: t, [k.field]: v }));
		}
	}

	function set(k: Kind, v: number): void {
		picked = { ...picked, [k.kind]: v };
		const held = rule(k.kind);
		if (held) void act(() => changeRule(held.id, { [k.field]: v }));
	}

	function retarget(id: number): void {
		target = id;
		keepTarget(id);
		void act(async () => {
			for (const k of KINDS) {
				const held = rule(k.kind);
				if (held) await changeRule(held.id, { targetId: id });
			}
		});
	}
</script>

<fieldset class="tell">
	<legend>Tell me when</legend>
	{#if !$messageRules}
		<p>Loading…</p>
	{:else if !targets.length}
		<p>An administrator has to add a message target under Connections first.</p>
	{:else}
		{#each KINDS as k (k.kind)}
			<div class="row">
				<button
					type="button"
					class="on"
					aria-pressed={rule(k.kind)?.enabled ?? false}
					disabled={busy}
					onclick={() => toggle(k)}
				>
					<span class="material-icons">{rule(k.kind)?.enabled ? 'check' : 'add'}</span>{k.label}
				</button>
				<select
					class="km-select"
					aria-label={`${k.label}, ${k.unit}`}
					value={value(k)}
					disabled={busy}
					onchange={(e) => set(k, Number(e.currentTarget.value))}
				>
					{#each choices(k) as c (c)}
						<option value={c}>{c} {k.unit}</option>
					{/each}
				</select>
			</div>
		{/each}
		{#if targets.length > 1}
			<label class="row to">
				Send to
				<select
					class="km-select"
					value={chosen}
					onchange={(e) => retarget(Number(e.currentTarget.value))}
				>
					{#each targets as t (t.id)}
						<option value={t.id}>{t.name}</option>
					{/each}
				</select>
			</label>
		{/if}
		<p>Arrives and leaves: on a place's sheet.</p>
	{/if}
	{#if err}<p class="err" role="alert">{err}</p>{/if}
</fieldset>

<style>
	.tell {
		margin: 0;
		padding: 4px 12px 8px;
		border: none;
		border-bottom: 1px solid var(--km-divider);
		min-width: 0;
	}
	legend {
		float: left;
		width: 100%;
		padding: 0 0 6px;
		font-size: 13px;
		font-weight: 600;
	}
	.row {
		clear: both;
		display: flex;
		gap: 8px;
		margin-bottom: 6px;
	}
	.on {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: 6px;
		color: var(--km-text);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	.on[aria-pressed='true'] {
		background: var(--km-selected);
		border-color: var(--km-primary);
	}
	.on .material-icons {
		font-size: 16px;
	}
	.row > .km-select {
		min-width: 0;
		width: 90px;
	}
	.to {
		align-items: center;
		font-size: 13px;
	}
	.to > .km-select {
		flex: 1;
	}
	p {
		clear: both;
		margin: 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.err {
		color: var(--km-danger);
	}
</style>
