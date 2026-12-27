<!--
  "Tell me when <device> arrives / leaves" on a place's sheet: one tap makes or ends
  a rule for the device shown.
-->
<script lang="ts">
	import {
		changeRule,
		keepTarget,
		makeRule,
		messageRules,
		preferredTarget
	} from '$lib/stores/messageRules';

	let { placeId }: { placeId: number } = $props();

	interface Device {
		serverId: string;
		id: number;
		name: string;
		disabled: boolean;
	}

	const DEVICE_KEY = 'km-message-device';
	let devices = $state<Device[]>([]);
	let device = $state('');
	let target = $state<number | null>(null);
	let busy = $state(false);
	let err = $state('');

	const key = (d: Pick<Device, 'serverId' | 'id'>) => `${d.serverId}:${d.id}`;

	$effect(() => {
		void fetch('/api/devices')
			.then((r) => (r.ok ? r.json() : []))
			.then((list: Device[]) => {
				devices = list.filter((d) => !d.disabled).sort((a, b) => a.name.localeCompare(b.name));
			})
			.catch(() => {});
	});

	const rules = $derived($messageRules?.rules ?? []);
	const targets = $derived($messageRules?.targets ?? []);
	const here = $derived(rules.filter((r) => r.placeId === placeId));

	// The device of a rule here, else the one picked last, else the first.
	const shown = $derived.by(() => {
		if (device) return device;
		const last = localStorage.getItem(DEVICE_KEY);
		const of = (k: string | null) => devices.find((d) => key(d) === k);
		const ruled = here.find((r) => r.enabled);
		return key(
			of(ruled ? `${ruled.serverId}:${ruled.deviceId}` : null) ??
				of(last) ??
				devices[0] ?? { serverId: '', id: 0 }
		);
	});
	const current = $derived(devices.find((d) => key(d) === shown));
	const rule = (kind: string) =>
		here.find((r) => r.kind === kind && `${r.serverId}:${r.deviceId}` === shown);
	const chosen = $derived(
		target ?? here.find((r) => r.enabled)?.targetId ?? preferredTarget(targets)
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

	function toggle(kind: 'arrives' | 'leaves'): void {
		const held = rule(kind);
		if (held?.enabled) void act(() => changeRule(held.id, { enabled: false }));
		else if (current && chosen !== null) {
			localStorage.setItem(DEVICE_KEY, shown);
			const d = current;
			const t = chosen;
			void act(() =>
				makeRule({ serverId: d.serverId, deviceId: d.id, kind, placeId, targetId: t })
			);
		}
	}

	/** Rules of this device and place follow the target picked. */
	function retarget(id: number): void {
		target = id;
		keepTarget(id);
		void act(async () => {
			for (const kind of ['arrives', 'leaves']) {
				const held = rule(kind);
				if (held) await changeRule(held.id, { targetId: id });
			}
		});
	}
</script>

{#if $messageRules && devices.length}
	<fieldset class="tell">
		<legend>Tell me when</legend>
		{#if !targets.length}
			<p>An administrator has to add a message target under Connections first.</p>
		{:else}
			<div class="row">
				<select
					class="km-select who"
					aria-label="Device"
					value={shown}
					onchange={(e) => (device = e.currentTarget.value)}
				>
					{#each devices as d (key(d))}
						<option value={key(d)}>{d.name}</option>
					{/each}
				</select>
				<div class="km-bar" role="group" aria-label="Events">
					{#each ['arrives', 'leaves'] as const as kind (kind)}
						<button
							type="button"
							aria-pressed={rule(kind)?.enabled ?? false}
							disabled={busy}
							onclick={() => toggle(kind)}
						>
							<span class="material-icons">{rule(kind)?.enabled ? 'check' : 'add'}</span>
							{kind === 'arrives' ? 'Arrives' : 'Leaves'}
						</button>
					{/each}
				</div>
			</div>
			{#if here.some((r) => r.enabled)}
				<p class="to">
					Sent to
					{#if targets.length > 1}
						<select
							class="km-select"
							aria-label="Send to"
							value={chosen}
							onchange={(e) => retarget(Number(e.currentTarget.value))}
						>
							{#each targets as t (t.id)}
								<option value={t.id}>{t.name}</option>
							{/each}
						</select>
					{:else}
						<strong>{targets[0].name}</strong>
					{/if}
				</p>
				<p>It names the device and the time. Add more under Preferences, Messages.</p>
			{/if}
		{/if}
		{#if err}<p class="err" role="alert">{err}</p>{/if}
	</fieldset>
{/if}

<style>
	.tell {
		margin: 0;
		padding: 0;
		border: none;
		min-width: 0;
	}
	legend {
		padding: 0;
		margin-bottom: 4px;
		font-size: 13px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: stretch;
	}
	.who {
		flex: 1;
		min-width: 0;
		min-height: 40px;
		font-size: 14px;
	}
	.km-bar {
		flex: none;
	}
	.km-bar > button {
		min-height: 40px;
		padding: 0 12px;
		font-size: 13px;
	}
	.km-bar .material-icons {
		font-size: 16px;
	}
	p {
		margin: 6px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.to {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--km-text);
	}
	.err {
		color: var(--km-danger);
	}
</style>
