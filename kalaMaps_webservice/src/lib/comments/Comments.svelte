<!--
	Comments on any page: a bubble at the right edge (also Alt+C) takes the screen
	as a picture, one paints on it, writes and saves. Mounted by the protected
	layout only while the setting is on, for administrators.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import {
		farEnough,
		fraction,
		scrub,
		STROKES_MAX_CHARS,
		TEXT_MAX,
		type CommentMeta,
		type Point
	} from '$lib/shared/comments';
	import { capture, OWN, type Shot } from './capture';
	import { installRing, ringEntries } from './errorRing';
	import Paint from './Paint.svelte';

	let { version }: { version: string } = $props();

	/** What one comment is about, taken at the tap. */
	type Draft = Pick<CommentMeta, 'page' | 'view' | 'theme' | 'log'> & {
		shot: Shot | null;
		url: string;
	};

	let draft = $state.raw<Draft>();
	let taking = $state(false);
	let strokes = $state<Point[][]>([]);
	let text = $state('');
	let saving = $state(false);
	let failed = $state(false);
	/** How much of the window the keyboard covers from below. */
	let keyboard = $state(0);
	let finger: number | undefined;

	const empty = $derived(!text.trim() && !strokes.length);

	onMount(() => {
		const uninstall = installRing(window);
		const vv = window.visualViewport;
		const covered = () =>
			(keyboard = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0);
		vv?.addEventListener('resize', covered);
		vv?.addEventListener('scroll', covered);
		return () => {
			uninstall();
			vv?.removeEventListener('resize', covered);
			vv?.removeEventListener('scroll', covered);
			close();
		};
	});

	async function write() {
		if (taking || draft) return;
		taking = true;
		const root = document.documentElement.dataset.theme;
		const dark =
			root === 'dark' ||
			(root !== 'bright' && window.matchMedia('(prefers-color-scheme: dark)').matches);
		const about = {
			page: scrub(location.pathname + location.search).slice(0, 2000),
			view: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
			theme: dark ? ('dark' as const) : ('bright' as const),
			log: ringEntries()
		};
		let shot: Shot | null = null;
		try {
			shot = await capture();
		} catch (e) {
			// The comment is still written, on the live page behind a clear sheet.
			console.warn('[comments] no screenshot', e);
		}
		strokes = [];
		text = '';
		failed = false;
		draft = { ...about, shot, url: shot ? URL.createObjectURL(shot.blob) : '' };
		taking = false;
	}

	function close() {
		if (draft?.url) URL.revokeObjectURL(draft.url);
		draft = undefined;
		finger = undefined;
	}

	const point = (e: PointerEvent) =>
		fraction(e.clientX, e.clientY, (e.currentTarget as Element).getBoundingClientRect());

	const full = () => JSON.stringify(strokes).length > STROKES_MAX_CHARS - 40;

	function down(e: PointerEvent) {
		if (finger !== undefined || e.button !== 0 || full()) return;
		finger = e.pointerId;
		(e.currentTarget as Element).setPointerCapture(finger);
		strokes.push([point(e)]);
	}

	function move(e: PointerEvent) {
		if (e.pointerId !== finger) return;
		const line = strokes[strokes.length - 1];
		const p = point(e);
		const box = (e.currentTarget as Element).getBoundingClientRect();
		if (farEnough(line[line.length - 1], p, box.width, box.height) && !full()) line.push(p);
	}

	function up(e: PointerEvent) {
		if (e.pointerId === finger) finger = undefined;
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		if (!draft || empty || saving) return;
		saving = true;
		const { page, view, theme, log, shot } = draft;
		const meta: CommentMeta = {
			text: text.trim(),
			strokes: $state.snapshot(strokes),
			page,
			version,
			view,
			theme,
			log,
			shot: shot && { w: shot.w, h: shot.h }
		};
		const body = new FormData();
		body.set('meta', JSON.stringify(meta));
		if (shot) body.set('shot', shot.blob, 'shot');
		const res = await fetch('/api/comments', { method: 'POST', body }).catch(() => undefined);
		saving = false;
		failed = !res?.ok;
		if (!failed) close();
	}

	function keys(e: KeyboardEvent) {
		if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyC') {
			e.preventDefault();
			if (draft) close();
			else void write();
		} else if (e.key === 'Escape' && draft) {
			e.stopPropagation();
			close();
		}
	}
</script>

<svelte:window onkeydowncapture={keys} />

<div {...{ [OWN]: '' }}>
	{#if draft}
		<div
			class="picture"
			style:width="min(100vw, calc(100lvh * {draft.view.w / draft.view.h}))"
			style:aspect-ratio="{draft.view.w} / {draft.view.h}"
		>
			{#if draft.url}
				<img src={draft.url} alt="The page as it was" />
			{/if}
			<Paint {strokes} />
			<div
				class="pen"
				role="application"
				aria-label="Paint on the picture"
				onpointerdown={down}
				onpointermove={move}
				onpointerup={up}
				onpointercancel={up}
			></div>
		</div>
		<form class="card" style:bottom={keyboard ? `${keyboard + 8}px` : ''} onsubmit={save}>
			{#if !draft.shot}
				<span class="note">No screenshot: paint on the page itself.</span>
			{/if}
			<input
				type="text"
				bind:value={text}
				maxlength={TEXT_MAX}
				placeholder="Comment"
				aria-label="Comment"
			/>
			<button type="button" onclick={() => strokes.pop()} disabled={!strokes.length}>Undo</button>
			<button type="submit" disabled={empty || saving}>{failed ? 'Retry' : 'Save'}</button>
			<button type="button" onclick={close} aria-label="Leave without saving">&#x2715;</button>
		</form>
	{:else}
		<button
			class="bubble"
			class:taking
			onclick={write}
			aria-label="Comment"
			title="Comment (Alt+C)"
		>
			<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
				<path d="M4 4.5h16v11.5H11l-5 4v-4H4z" />
			</svg>
		</button>
	{/if}
</div>

<style>
	.bubble {
		position: fixed;
		z-index: 100000;
		right: 0;
		top: calc(50% - 22px);
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		padding: 0;
		border: 1px solid var(--km-border);
		border-right: 0;
		border-radius: 22px 0 0 22px;
		background: color-mix(in srgb, var(--km-surface-sunk) 85%, transparent);
		color: var(--km-text);
		cursor: pointer;
	}

	.bubble.taking {
		opacity: 0.4;
		cursor: progress;
	}

	.bubble path {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linejoin: round;
	}

	.picture {
		position: fixed;
		z-index: 100001;
		top: 0;
		left: 0;
	}

	img,
	.pen {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}

	.pen {
		touch-action: none;
		cursor: crosshair;
	}

	.card {
		position: fixed;
		z-index: 100002;
		left: 50%;
		bottom: calc(16px + env(safe-area-inset-bottom));
		transform: translateX(-50%);
		width: min(760px, calc(100vw - 16px));
		box-sizing: border-box;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		padding: 6px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-divider);
		border-radius: 8px;
		box-shadow: 0 4px 16px var(--km-shadow-50);
	}

	.note {
		flex: 1 0 100%;
		padding: 0 8px;
		font-size: 13px;
		color: var(--km-text);
	}

	input {
		flex: 1;
		min-width: 0;
		height: 40px;
		padding: 0 8px;
		border: 1px solid var(--km-border);
		border-radius: 4px;
		background: var(--km-surface-deep);
		color: var(--km-text);
		font: inherit;
		/* Under 16 px a phone zooms in on the field. */
		font-size: 16px;
	}

	input:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.card button {
		min-width: 40px;
		height: 40px;
		padding: 0 8px;
		border: 1px solid var(--km-border);
		border-radius: 4px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
		cursor: pointer;
	}

	.card button:disabled {
		opacity: 0.35;
		cursor: default;
	}
</style>
