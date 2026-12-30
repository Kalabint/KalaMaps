<!--
  The Traccar Client settings every setup QR carries (km_settings osmand.qr_params),
  saved through the settings API. Accuracy, the four numbers and the two switches are
  required and always in the QR (an empty number field blocks Save); the last two only
  when set, otherwise the app keeps its own.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import {
		ACCURACIES,
		DEFAULT_QR_PARAMS,
		QR_BOOLS,
		QR_INTS,
		validateQrParams,
		type Accuracy,
		type QrBoolKey,
		type QrIntKey,
		type QrParams
	} from '$lib/shared/phoneQr';
	import { errorOf } from './phoneSetup';

	let {
		params,
		onsaved,
		onclose
	}: {
		/** The saved values. */
		params: QrParams;
		onsaved: (params: QrParams) => void;
		onclose: () => void;
	} = $props();

	const KEY = '/api/settings/osmand.qr_params';
	const INTS = Object.keys(QR_INTS) as QrIntKey[];
	const SWITCHES: QrBoolKey[] = ['wakelock', 'stop_detection'];
	const OPTIONAL: QrBoolKey[] = ['buffer', 'prefer_platform_providers'];
	type Tri = 'app' | 'on' | 'off';
	const ACCURACY_LABEL: Record<Accuracy, string> = {
		highest: 'Highest',
		high: 'High',
		medium: 'Medium',
		low: 'Low'
	};

	function draftOf(p: QrParams) {
		const d = { ...DEFAULT_QR_PARAMS, ...p };
		return {
			accuracy: d.accuracy ?? 'highest',
			ints: Object.fromEntries(INTS.map((k) => [k, d[k]])) as Record<QrIntKey, number | null>,
			switches: Object.fromEntries(SWITCHES.map((k) => [k, d[k] === true])) as Record<
				QrBoolKey,
				boolean
			>,
			optional: Object.fromEntries(
				OPTIONAL.map((k) => [k, p[k] === undefined ? 'app' : p[k] ? 'on' : 'off'])
			) as Record<QrBoolKey, Tri>
		};
	}
	let draft = $state(draftOf(untrack(() => params)));

	function valueOf(): QrParams {
		const v: Record<string, unknown> = { accuracy: draft.accuracy };
		for (const k of INTS) v[k] = draft.ints[k];
		for (const k of SWITCHES) v[k] = draft.switches[k];
		for (const k of OPTIONAL) if (draft.optional[k] !== 'app') v[k] = draft.optional[k] === 'on';
		return v as QrParams;
	}

	/** An emptied number input binds to null; a stored value needs the number. */
	const empty = (k: QrIntKey) => draft.ints[k] === null || draft.ints[k] === undefined;

	let busy = $state(false);
	let status = $state<{ ok: boolean; text: string } | null>(null);

	async function save() {
		if (INTS.some(empty)) return;
		const value = valueOf();
		const bad = validateQrParams(value);
		if (bad) {
			status = { ok: false, text: bad };
			return;
		}
		busy = true;
		status = null;
		const res = await fetch(KEY, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ value })
		}).catch(() => null);
		busy = false;
		if (res?.ok) {
			onsaved(value);
			status = { ok: true, text: 'Saved' };
		} else status = { ok: false, text: res ? await errorOf(res) : 'The request failed.' };
	}

	async function reset() {
		busy = true;
		status = null;
		const res = await fetch(KEY, { method: 'DELETE' }).catch(() => null);
		busy = false;
		if (res?.ok) {
			draft = draftOf(DEFAULT_QR_PARAMS);
			onsaved({ ...DEFAULT_QR_PARAMS });
			status = { ok: true, text: 'Defaults restored' };
		} else status = { ok: false, text: res ? await errorOf(res) : 'The request failed.' };
	}
</script>

<section class="card qr-settings" data-testid="qr-form" aria-label="QR settings">
	<div class="card-head">
		<h2>QR settings</h2>
		<button type="button" class="card-x" onclick={onclose} aria-label="Close the QR settings"
			>✕</button
		>
	</div>
	<form
		novalidate
		oninput={() => (status = null)}
		onsubmit={(e) => {
			e.preventDefault();
			save();
		}}
	>
		<div class="grid">
			<label class="fld">
				<span>Location accuracy</span>
				<select data-testid="qr-accuracy" bind:value={draft.accuracy}>
					{#each ACCURACIES as a (a)}<option value={a}>{ACCURACY_LABEL[a]}</option>{/each}
				</select>
			</label>
			{#each INTS as k (k)}
				<label class="fld">
					<span>{QR_INTS[k].label}</span>
					<span class="with-unit">
						<input
							type="number"
							inputmode="numeric"
							step="1"
							min={QR_INTS[k].min}
							max={QR_INTS[k].max}
							data-testid="qr-{k}"
							bind:value={draft.ints[k]}
						/>
						<span class="unit">{QR_INTS[k].unit}</span>
					</span>
					{#if empty(k)}<span class="form-error" data-testid="qr-{k}-error">Enter a number</span
						>{/if}
					{#if k === 'heartbeat'}<span class="hint">0 = off, else at least 60</span>{/if}
				</label>
			{/each}
		</div>

		<div class="switches">
			{#each SWITCHES as k (k)}
				<label class="switch">
					<span class="toggle sm">
						<input type="checkbox" data-testid="qr-{k}" bind:checked={draft.switches[k]} />
						<span class="track"></span><span class="thumb"></span>
					</span>
					{QR_BOOLS[k]}
				</label>
			{/each}
		</div>

		<div class="optional">
			{#each OPTIONAL as k (k)}
				<div class="opt-row">
					<span class="opt-name">{QR_BOOLS[k]}</span>
					<div class="seg" role="group" aria-label={QR_BOOLS[k]} data-testid="qr-{k}">
						{#each [['app', 'App default'], ['on', 'On'], ['off', 'Off']] as [v, label] (v)}
							<button
								type="button"
								class:on={draft.optional[k] === v}
								aria-pressed={draft.optional[k] === v}
								onclick={() => {
									draft.optional[k] = v as Tri;
									status = null;
								}}>{label}</button
							>
						{/each}
					</div>
				</div>
			{/each}
		</div>

		<div class="acts">
			<button
				type="submit"
				class="btn btn-accent"
				data-testid="qr-save"
				disabled={busy || INTS.some(empty)}>{busy ? 'Saving…' : 'Save'}</button
			>
			<button
				type="button"
				class="btn btn-ghost"
				data-testid="qr-reset"
				disabled={busy}
				onclick={reset}>Reset to defaults</button
			>
			{#if status}
				<span class={status.ok ? 'form-ok' : 'form-error'} data-testid="qr-status"
					>{status.text}</span
				>
			{/if}
		</div>
	</form>
</section>

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: 12px 14px;
	}
	.with-unit {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.with-unit input {
		flex: 1 1 auto;
		min-width: 0;
		width: 100%;
		font-family: ui-monospace, Menlo, monospace;
	}
	.unit {
		min-width: 1.2em;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.switches {
		display: flex;
		flex-wrap: wrap;
		gap: 10px 28px;
		margin-top: 16px;
	}
	.optional {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 16px;
		padding-top: 14px;
		border-top: 1px solid var(--km-divider-soft);
	}
	.opt-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px 16px;
		flex-wrap: wrap;
		max-width: 34rem;
	}
	.opt-name {
		font-size: 0.875rem;
		color: var(--km-text);
	}
	.acts .form-ok,
	.acts .form-error {
		margin: 0 0 0 4px;
	}
	@media (max-width: 1023px) {
		.grid {
			grid-template-columns: 1fr 1fr;
		}
		.grid .fld:first-child {
			grid-column: 1 / -1;
		}
		/* Each optional setting: its name, then the three choices across the width. */
		.optional {
			gap: 14px;
		}
		.opt-row {
			flex-direction: column;
			align-items: stretch;
			gap: 6px;
		}
		.opt-row .seg {
			display: flex;
		}
		.opt-row .seg button {
			flex: 1 1 0;
			white-space: nowrap;
			padding: 9px 8px;
		}
	}
</style>
