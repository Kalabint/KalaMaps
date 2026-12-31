<!--
  The settings of one device, arranged as Traccar's form: folding parts, the note, Cancel
  and Save. Nothing is stored before Save.
-->
<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { goneDevices } from '$lib/stores/devices';
	import { afterNavigate, beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { LiveData, followDevice } from '$lib/stores/shared';
	import { cardOpen, isMapPath } from '$lib/stores/cardDismissed';
	import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { parseDeviceRefKey } from '$lib/deviceRef';
	import { agoSeconds } from '$lib/utils/settingsPage';
	import { setOwnColors, swatches, type Swatch } from '$lib/utils/deviceColor';
	import { CATEGORY_ICONS, DEFAULT_ICON, withLook, type DeviceLook } from '$lib/utils/deviceLooks';
	import { deviceCardKeys, parsePositionItems, type UserPrefs } from '$lib/userPrefs';
	import { DEVICE_FIELDS, type DeviceFieldKey } from '$lib/shared/deviceFields';
	import {
		mergeKnown,
		readValue,
		OWN_KEYS,
		type CardSource,
		type Known
	} from '$lib/utils/deviceCardRows';
	import { watchParked } from '$lib/utils/parkedState.svelte';
	import PhoneCard, { type CardState } from '../../PhoneCard.svelte';
	import { errorOf } from '../../connections/phoneSetup';
	import FormPart from './FormPart.svelte';
	import FormField from './FormField.svelte';
	import AttributeList from './AttributeList.svelte';
	import Tick from './Tick.svelte';

	let { data } = $props();

	let ref = $derived(data.ref);
	let target = $derived(parseDeviceRefKey(ref)!);
	let listed = $derived(
		(data.everyDevice ?? []).find((d) => d.serverId === target.serverId && d.id === target.deviceId)
	);
	let name = $derived(listed?.name ?? `Device ${target.deviceId}`);
	let synced = $derived(data.details.source === 'traccar');
	/** A phone KalaMaps receives itself: its identifier is set here. */
	let phone = $derived(data.details.source === 'osmand');

	// ── The form: what is typed and ticked, and what it was as the page opened ──
	function read() {
		const look = data.prefs.deviceLooks[data.ref] ?? {};
		return {
			values: Object.fromEntries(
				DEVICE_FIELDS.map((f) => [f.key, data.details.values[f.key] ?? ''])
			) as Record<DeviceFieldKey, string>,
			uniqueId: listed?.uniqueId ?? '',
			color: look.color,
			atStart: look.atStart !== false,
			hidden: look.hidden === true,
			main: data.prefs.mainDevice === data.ref,
			forAll: look.positionItems === undefined,
			common: parsePositionItems(data.prefs.positionItems),
			own: deviceCardKeys(data.prefs, data.ref)
		};
	}
	// Read once per device: a reload of the page's data leaves what is typed.
	let filled = untrack(() => data.ref);
	let start = $state.raw(untrack(read));
	let draft = $state(untrack(read));
	$effect.pre(() => {
		if (data.ref === filled) return;
		filled = data.ref;
		untrack(() => {
			start = read();
			draft = read();
			errorMsg = '';
			qrCard = null;
		});
	});

	const fieldOf = (key: DeviceFieldKey) => DEVICE_FIELDS.find((f) => f.key === key)!;
	const extra = DEVICE_FIELDS.filter((f) => f.key !== 'name' && f.key !== 'note');
	const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
	let categories = $derived([
		{ value: '', label: 'Default', icon: DEFAULT_ICON },
		...[...new Set([...Object.keys(CATEGORY_ICONS), start.values.category])]
			.filter(Boolean)
			.sort()
			.map((c) => ({ value: c, label: sentence(c), icon: CATEGORY_ICONS[c] ?? DEFAULT_ICON }))
	]);

	// The automatic colour follows the order of every device (the layout sets it).
	let choices = $derived.by(() => {
		setOwnColors(data.prefs.deviceLooks);
		return swatches(target, draft.color);
	});
	const isChosen = (s: Swatch) => (draft.color === undefined ? s.auto : s.slot === draft.color);

	// ── Its values ──
	let now = $state(Date.now());
	let position = $derived($LiveData.positions[ref]);
	let info = $derived($deviceInfo.byDevice[ref] ?? null);
	const parked = watchParked(
		() => ref,
		() => position,
		() => now
	);
	let since = $derived(parked.stand ? (parked.stand.parked?.since ?? null) : undefined);
	let seen: { ref: string; known: Known } | null = null;
	/** What it has sent: the stored fixes of late, then each live position. */
	let known = $derived.by(() => {
		const at = seen?.ref === ref ? seen : (seen = { ref, known: data.values });
		if (position) at.known = mergeKnown(at.known, position.fixes ?? [position]);
		return at.known;
	});
	/** A value the newest fix does not have carries its age. */
	let reports = $derived.by(() => {
		const entries = Object.entries(known);
		const source: CardSource = {
			position: { attributes: Object.fromEntries(entries.map(([k, v]) => [k, v.value])) },
			info,
			parked: since,
			now
		};
		const has = new Map(Object.entries(source.position!.attributes!));
		const newest = Math.max(0, ...entries.map(([, v]) => v.at));
		const keys = [...new Set([...OWN_KEYS, ...entries.map(([k]) => k)])];
		const out = new Map(
			keys.map((key) => {
				const r = readValue(key, has, source);
				if (!r) return [key, ''];
				const at = r.at ?? (known[key]?.at < newest ? known[key].at : undefined);
				return [key, at === undefined ? r.value : `${r.value} (${agoSeconds((now - at) / 1000)})`];
			})
		);
		const note = draft.values.note.trim();
		if (note) out.set('note', note);
		return out;
	});
	let chosen = $derived(draft.forAll ? draft.common : draft.own);

	function choose(keys: string[]): void {
		if (draft.forAll) draft.common = keys;
		else draft.own = keys;
	}
	function forAll(on: boolean): void {
		// A list of its own starts as a copy of what the card shows; one ticked here stays.
		if (!on && start.forAll && draft.own.join() === start.own.join()) draft.own = [...draft.common];
		draft.forAll = on;
	}

	// ── A phone's QR code (admin) ──
	let qrCard = $state.raw<CardState | null>(null);
	let savedQr = $state.raw<typeof data.qrParams>(undefined);
	function showQr(): void {
		qrCard = qrCard
			? null
			: {
					kind: 'setup',
					serverId: target.serverId,
					id: target.deviceId,
					name,
					uniqueId: start.uniqueId
				};
	}

	// ── Save and Cancel ──
	let errorMsg = $state('');
	let busy = $state(false);

	async function send(method: string, url: string, body: unknown): Promise<void> {
		const res = await fetch(url, {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		}).catch(() => {
			throw new Error('Could not reach the server.');
		});
		if (!res.ok) throw new Error(await errorOf(res));
	}

	/** The details changed; a field emptied is given back to the sync, where there is one. */
	function detailChange() {
		const change: Partial<Record<DeviceFieldKey, string>> = {};
		const reset: DeviceFieldKey[] = [];
		for (const { key } of DEVICE_FIELDS) {
			const value = draft.values[key].trim();
			if (value === start.values[key]) continue;
			if (!value && synced && fieldOf(key).sync) {
				reset.push(key);
				// A name is never empty: it stays until the sync's arrives.
				if (key === 'name') continue;
			}
			change[key] = value;
		}
		return Object.keys(change).length || reset.length
			? { serverId: target.serverId, ...change, ...(reset.length && { reset }) }
			: null;
	}

	/** The user's own preferences changed. */
	function prefsChange() {
		const patch: Partial<Pick<UserPrefs, 'deviceLooks' | 'mainDevice' | 'positionItems'>> = {};
		const look: Partial<DeviceLook> = {};
		if (draft.color !== start.color) look.color = draft.color;
		if (draft.atStart !== start.atStart) look.atStart = draft.atStart ? undefined : false;
		if (draft.hidden !== start.hidden) look.hidden = draft.hidden || undefined;
		const own = draft.own.join(',');
		if (draft.forAll) {
			if (!start.forAll) look.positionItems = undefined;
			const common = draft.common.join(',');
			if (common !== start.common.join(',')) patch.positionItems = common;
		} else if (start.forAll || own !== start.own.join(',')) look.positionItems = own;
		if (Object.keys(look).length) patch.deviceLooks = withLook(data.prefs.deviceLooks, ref, look);
		if (draft.main !== start.main) patch.mainDevice = draft.main ? ref : null;
		return Object.keys(patch).length ? patch : null;
	}

	async function save(): Promise<void> {
		busy = true;
		errorMsg = '';
		const api = `/api/devices/${target.deviceId}`;
		try {
			// The identifier first: it is the one another device can have taken.
			const uniqueId = draft.uniqueId.trim();
			if (data.canEdit && phone && uniqueId !== start.uniqueId)
				await send('PATCH', `${api}/phone`, { serverId: target.serverId, uniqueId });
			const details = data.canEdit ? detailChange() : null;
			if (details) await send('PATCH', `${api}/details`, details);
			const prefs = prefsChange();
			if (prefs) await send('PUT', '/api/user/prefs', prefs);
		} catch (e) {
			errorMsg = (e as Error).message;
			return;
		} finally {
			// Also after a refusal: what was stored before it shows.
			await invalidateAll();
			busy = false;
		}
		leave();
	}

	// ── The way back: to where one came from; to the map with this device's card ──
	let cameFromApp = false;
	afterNavigate(({ from }) => {
		cameFromApp = !!from?.url;
	});
	function leave(): void {
		if (cameFromApp) history.back();
		else void goto('/settings/devices');
	}
	let toMap = false;
	beforeNavigate((nav) => {
		if (nav.type === 'popstate') toMap = true;
	});
	onDestroy(() => {
		if (typeof window === 'undefined' || !toMap || !isMapPath(window.location.pathname)) return;
		// Hidden just now: there is nothing to follow.
		if (get(goneDevices).has(ref)) return;
		followDevice.set(ref);
		cardOpen.show();
	});

	onMount(() => {
		openTRCWebSocket();
		void loadDeviceDetails();
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
</script>

<svelte:head>
	<title>KalaMaps - {name}</title>
</svelte:head>

<div class="settings-content">
	<div class="form">
		{#key ref}
			<div class="parts">
				<FormPart title="Required" open>
					<FormField
						label="Name"
						maxlength={fieldOf('name').max}
						disabled={!data.canEdit}
						bind:value={draft.values.name}
					/>
					<FormField
						label="Identifier"
						maxlength={64}
						disabled={!data.canEdit || !phone}
						bind:value={draft.uniqueId}
						help={draft.uniqueId === start.uniqueId
							? 'IMEI, serial number, or other ID. It must match the identifier the device reports to the server.'
							: 'The phone keeps sending the old identifier until it scans its QR code again.'}
					/>
				</FormPart>
				<FormPart title="Extra">
					{#each extra as f (f.key)}
						<FormField
							label={f.label}
							kind={f.kind === 'category' ? 'choice' : 'text'}
							options={f.kind === 'category' ? categories : []}
							type={f.key === 'phone' ? 'tel' : 'text'}
							maxlength={f.max}
							disabled={!data.canEdit}
							bind:value={draft.values[f.key]}
						/>
					{/each}
					<div class="swatches" role="radiogroup" aria-label="Colour">
						{#each choices as s, i (i)}
							<button
								type="button"
								role="radio"
								aria-checked={isChosen(s)}
								aria-label={s.auto ? 'Automatic colour' : `Colour ${i + 1}`}
								title={s.auto ? 'Automatic colour' : undefined}
								data-colour={s.auto ? 'auto' : s.slot}
								onclick={() => (draft.color = s.auto ? undefined : s.slot!)}
							>
								<span style:background={s.css}>
									{#if isChosen(s)}<span class="material-icons">check</span>{/if}
								</span>
							</button>
						{/each}
					</div>
					<label class="tick">
						<Tick bind:checked={draft.main} />Main device
					</label>
					<label
						class="tick"
						title="Its tracks are drawn as soon as Map opens, and Places starts with it ticked."
					>
						<Tick bind:checked={draft.atStart} />Tracks on Map
					</label>
					<label
						class="tick"
						title="It leaves the map and the device lists. Its data goes on being loaded."
					>
						<Tick bind:checked={draft.hidden} />Hide this device
					</label>
					{#if data.canEdit && phone && start.uniqueId}
						<button type="button" class="btn btn-ghost qr" aria-expanded={!!qrCard} onclick={showQr}
							>QR code</button
						>
						{#if qrCard}
							<PhoneCard
								card={qrCard}
								origin={window.location.origin}
								qrParams={savedQr ?? data.qrParams}
								onchange={(from, to) => {
									if (qrCard === from) qrCard = to;
								}}
								onqrsaved={(p) => (savedQr = p)}
							/>
						{/if}
					{/if}
				</FormPart>
				<FormPart title="Attributes">
					<AttributeList
						{chosen}
						common={draft.common}
						{reports}
						forAll={draft.forAll}
						onforall={forAll}
						onchoose={choose}
					/>
				</FormPart>
			</div>
			<div class="note">
				<FormField
					label="Note"
					kind="multiline"
					maxlength={fieldOf('note').max}
					disabled={!data.canEdit}
					bind:value={draft.values.note}
				/>
			</div>
		{/key}

		{#if errorMsg}
			<div class="notice warn" role="alert">
				<span class="material-icons">error_outline</span><span>{errorMsg}</span>
			</div>
		{/if}
		<div class="buttons">
			<button type="button" class="btn btn-ghost" onclick={leave}>Cancel</button>
			<button type="button" class="btn btn-accent" disabled={busy} onclick={save}>Save</button>
		</div>
	</div>
</div>

<style>
	.form {
		max-width: 440px;
		margin: 0 auto;
	}
	.note {
		--ff-ground: var(--km-ground);
		margin-top: 20px;
	}
	.buttons {
		display: flex;
		justify-content: space-evenly;
		margin-top: 16px;
	}
	.buttons .btn {
		flex-basis: 33%;
		justify-content: center;
		min-height: 44px;
	}
	.buttons .btn:disabled {
		opacity: 0.5;
	}
	.swatches {
		display: flex;
		justify-content: space-between;
	}
	.swatches button {
		display: flex;
		flex: 1;
		justify-content: center;
		min-width: 0;
		padding: 5px 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}
	.swatches button > span {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 50%;
	}
	.swatches [aria-checked='true'] > span {
		box-shadow:
			0 0 0 2px var(--km-surface),
			0 0 0 4px var(--km-text-strong);
	}
	.swatches .material-icons {
		font-size: 18px;
		/* theme-lint: data colour (the tick on a device's colour) */
		color: #111;
	}
	.tick {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 32px;
		margin: 0;
		font-size: 14px;
		color: var(--km-text-strong);
		cursor: pointer;
	}
	.qr {
		justify-content: center;
		min-height: 44px;
	}
</style>
