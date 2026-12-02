<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { apiFetch } from '$lib/utils/settingsPage';
	import type { DeviceSecondaryField } from '$lib/userPrefs';

	export let data;

	let busy = false;
	let errorMsg = '';

	async function save(patch: Record<string, unknown>) {
		busy = true;
		const r = await apiFetch('PUT', '/api/user/prefs', patch);
		busy = false;
		errorMsg = r.message;
	}
</script>

<svelte:head>
	<title>KalaMaps - Preferences</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Preferences</h3>
	</div>
	<p class="ch-sub">
		Your own view settings — stored per account, so they follow you to any browser. Nobody else's
		view changes.
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Map sidebar</h4>
				<span class="src">km_users.prefs</span>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Device detail</span></div>
				<div class="desc">Second line of each device row, shown before the connection status.</div>
			</div>
			<div class="set-ctl">
				<select
					class="pref-select"
					disabled={busy}
					value={data.prefs.deviceSecondary}
					on:change={(e) =>
						save({ deviceSecondary: e.currentTarget.value as DeviceSecondaryField })}
				>
					{#each data.deviceSecondaryFields as f (f.value)}
						<option value={f.value}>{f.label}</option>
					{/each}
				</select>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Hide disabled devices</span></div>
				<div class="desc">
					Leave devices disabled in Traccar out of the sidebar list and the live map layer. Off
					shows them like any other device.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.hideDisabledDevices}
						disabled={busy}
						on:change={(e) => save({ hideDisabledDevices: e.currentTarget.checked })}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Charge reading</span></div>
				<div class="desc">
					Show the number under the battery icon — percent for a phone, supply voltage for a
					hardwired vehicle tracker. Off leaves the icon alone.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.deviceBatteryText}
						disabled={busy}
						on:change={(e) => save({ deviceBatteryText: e.currentTarget.checked })}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Settings pages</h4>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Show internal names</span></div>
				<div class="desc">
					Setting keys, table names, job names and the technical descriptions, beside the plain
					labels.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.showInternalNames}
						disabled={busy}
						on:change={async (e) => {
							await save({ showInternalNames: e.currentTarget.checked });
							// The settings layout reads the preference: take it up at once.
							await invalidateAll();
						}}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>
	</div>
</div>

<style>
	.pref-select {
		width: 100%;
		background: rgba(255, 255, 255, 0.04);
		color: var(--km-text-strong);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 7px 9px;
		font-size: 13px;
	}

	.pref-select:disabled {
		opacity: 0.6;
	}

	/* The native options popup does NOT inherit the control's translucent
	   backdrop — it renders on the UA default (white), which turned the light
	   text invisible. Options must carry their own solid colours. */
	.pref-select option {
		background: #1e1e1e;
		color: #eee;
	}
</style>
