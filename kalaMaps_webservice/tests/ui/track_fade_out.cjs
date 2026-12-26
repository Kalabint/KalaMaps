#!/usr/bin/env node
// What the track cloud does with points that LEAVE the map, against a running
// webservice. track_fade.cjs watches one pixel that stays covered: it rises on a
// first load and never blinks. This reads the whole view on every rendered frame
// and sorts its pixels by what a change does to them:
//   stay    covered before and after : must not blink (as track_fade.cjs)
//   arrive  empty before, covered after: must fade in
//   leave   covered before, empty after: must fade out, not vanish in one frame
// The changes: a shorter date range and a longer one (the tiles reload), a second
// change while the first one's tiles still fade in, every
// device but the first switched off and on again (the tiles reload), a zoom
// across a tile level and back (another tile level is drawn), and every device
// switched off (the whole layer goes). A change that moves no pixel into a class
// prints a skip line for it. With the smoke_seed.sql devices there is one more:
// a view that holds the older track alone, where a shorter range empties every
// tile, so nothing new is drawn for the old points to wait for.
// The basemap is hidden over a white background, so a pixel's coverage
// (1 - min(r,g,b)/255) is the cloud alone. The clock the fades read
// (performance.now) is stepped 1/60 s per rendered frame, so a 400 ms fade is 24
// frames however slowly SwiftShader draws them.
// On a stack without data: tests/ui/smoke_seed.sql first.
// Usage: node tests/ui/track_fade_out.cjs [base]
const { BASE, run, api } = require('./harness.cjs');

const VIEW = { width: 400, height: 300 };
/** The camera over both tracks of smoke_seed.sql. */
const SEED_VIEW = 'longitude=5.0&latitude=52.24&zoom=9&pitch=0&bearing=0';
/** A view of smoke_seed.sql's older track alone (device 2, between its first two waypoints). */
const SEED_OLD_ONLY = { center: [5.143, 52.158], zoom: 12 };
/** Fewer pixels than this in a class: nothing to judge. */
const MIN_PIXELS = 40;
/** The largest share of a class's coverage one frame may add or take. A 24-frame fade moves 4% per frame. */
const MAX_STEP = 0.34;

/** In the page: white background under the cloud, a stepped clock, and a whole-view reader on every render. */
function install() {
	const m = window.__kalaMap;
	const f = (window.__fadeOut = { frames: [], layer: [], on: false, hidden: false });
	const real = performance.now.bind(performance);
	let v = real();
	performance.now = () => v;
	const hide = () => {
		if (!m.style?._loaded) return;
		for (const l of m.getStyle().layers) {
			if (l.type !== 'custom' && l.id !== 'km-white' && m.getLayoutProperty(l.id, 'visibility') !== 'none')
				m.setLayoutProperty(l.id, 'visibility', 'none');
		}
		if (!m.getLayer('km-white')) {
			m.addLayer({ id: 'km-white', type: 'background', paint: { 'background-color': '#fff' } }, m.getStyle().layers[0]?.id);
		}
		f.hidden = true;
	};
	m.on('styledata', hide);
	hide();
	const gl = m.painter.context.gl;
	m.on('render', () => {
		v += 1000 / 60;
		if (!f.on || !f.hidden) return;
		const w = gl.drawingBufferWidth;
		const h = gl.drawingBufferHeight;
		const buf = new Uint8Array(w * h * 4);
		gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
		const cov = new Uint8Array(w * h);
		for (let i = 0, j = 0; i < buf.length; i += 4, j++) cov[j] = 255 - Math.min(buf[i], buf[i + 1], buf[i + 2]);
		f.frames.push(cov);
		// The alpha deck hands the cloud's shader for its layer opacity (it applies a 1/2.2 gamma).
		const deck = m._controls.find((c) => c._deck)?._deck;
		const l = deck?.layerManager?.getLayers().find((x) => x.id === 'device-tracks-mvt');
		f.layer.push(l ? l.props.opacity ** (1 / 2.2) : 0);
	});
}

/** In the page: 7 days, then All again a few frames after its tiles are in, their fade still under way. */
async function twice() {
	const m = window.__kalaMap;
	const deck = m._controls.find((c) => c._deck)._deck;
	const tiles = () =>
		deck.layerManager
			.getLayers()
			.find((x) => x.id === 'device-tracks-mvt')
			.state.tileset.tiles.filter((t) => t.isVisible);
	const press = (label) =>
		[...document.querySelectorAll('.tr-dates .km-bar button')].find((b) => b.textContent.trim() === label).click();
	const before = tiles().map((t) => [t, t.gen]);
	press('7 days');
	while (!before.every(([t, gen]) => t.gen > gen)) await new Promise((r) => setTimeout(r, 20));
	for (let n = 0; n < 3; n++)
		await new Promise((r) => {
			m.once('render', r);
			m.triggerRepaint();
		});
	press('All');
}

/** In the page: whether the cloud is loaded and no fade is under way (tileFade.ts, fade.ts). */
function settled() {
	const deck = window.__kalaMap._controls.find((c) => c._deck)._deck;
	const l = deck.layerManager.getLayers().find((x) => x.id === 'device-tracks-mvt');
	if (!l) return true;
	const set = l.state?.tileset;
	if (!set?.isLoaded || l.props.opacity < 1) return false;
	const now = performance.now();
	// 450: FADE.ms and tileFade.ts's tail. A tile without points draws nothing, so its fade never starts.
	return set.tiles.every(
		(t) =>
			!t.under?.some((u) => now < u.fade.gone) &&
			!(t.heldUntil > now) &&
			(!t.isVisible || !t.content?.points?.positions?.value?.length || (t.fade?.start && now - t.fade.start > 450))
	);
}

/**
 * In the page: runs `action`, records every frame until the cloud has settled and
 * no frame has been drawn for a second, then sorts the pixels by the first and
 * the last frame and returns each class's size and its mean coverage per frame.
 * The end is the cloud's state, not a time: a change is some 50 frames, and a
 * loaded machine takes seconds for one.
 */
async function record(actionSrc, settledSrc) {
	const f = window.__fadeOut;
	const m = window.__kalaMap;
	const done = new Function(`return (${settledSrc})`)();
	let over = false;
	f.frames = [];
	f.layer = [];
	f.on = true;
	await new Function(`return (${actionSrc})`)()();
	m.triggerRepaint();
	const t0 = Date.now();
	// The cap is for a cloud that never settles, which fails the change.
	for (let n = -1, since = t0; !over && Date.now() - t0 < 300000; ) {
		await new Promise((r) => setTimeout(r, 100));
		if (f.frames.length !== n) {
			n = f.frames.length;
			since = Date.now();
		}
		over = Date.now() - t0 > 2500 && Date.now() - since > 1000 && done();
	}
	f.on = false;
	const first = f.frames[0];
	const last = f.frames.at(-1);
	const ON = 77; // 0.3 of full coverage: a point's own pixel reads 0.65 and more
	const OFF = 13;
	const cls = { stay: [], arrive: [], leave: [] };
	for (let i = 0; i < first.length; i++) {
		if (first[i] > ON && last[i] > ON) cls.stay.push(i);
		else if (first[i] < OFF && last[i] > ON) cls.arrive.push(i);
		else if (first[i] > ON && last[i] < OFF) cls.leave.push(i);
	}
	const out = { frames: f.frames.length, settled: over, layer: f.layer };
	// One point is drawn at 0.8, so where one point alone covers a pixel, its coverage
	// follows the fade. Under stacked points it stays near full until the alpha is
	// low: the steps are judged on the single points.
	const SINGLE = 210;
	const single = { arrive: cls.arrive.filter((i) => last[i] <= SINGLE), leave: cls.leave.filter((i) => first[i] <= SINGLE) };
	for (const [name, idx] of Object.entries(single)) if (idx.length >= 40) cls[name] = idx;
	for (const [name, idx] of Object.entries(cls)) {
		out[name] = {
			pixels: idx.length,
			curve: f.frames.map((cov) => {
				let s = 0;
				for (const i of idx) s += cov[i];
				return idx.length ? s / idx.length / 255 : 0;
			})
		};
	}
	f.frames = [];
	return out;
}

/** A class's curve as shares of its full coverage, runs of one value folded: "1.00 x3 0.52 0.00 x9". */
function shape(curve, full) {
	const out = [];
	for (const v of curve.map((c) => (c / full).toFixed(2))) {
		const prev = out.at(-1);
		if (prev && prev.v === v) prev.n++;
		else out.push({ v, n: 1 });
	}
	return out.map((r) => (r.n > 1 ? `${r.v} x${r.n}` : r.v)).join(' ');
}

/** The checks on one recorded change. `expect` names the classes the change is made for. */
function judge(check, label, r, expect) {
	const { stay, arrive, leave } = r;
	check(r.settled, `${label}: the cloud settles`);
	console.log(`${label}: ${r.frames} frames; pixels staying ${stay.pixels}, arriving ${arrive.pixels}, leaving ${leave.pixels}`);
	const steps = (c) => c.slice(1).map((v, i) => v - c[i]);
	if (stay.pixels >= MIN_PIXELS) {
		const floor = 0.8 * Math.min(stay.curve[0], stay.curve.at(-1));
		const min = Math.min(...stay.curve);
		check(min >= floor, `${label}: what stays never blinks`, `lowest ${(min / stay.curve[0]).toFixed(2)} of its coverage before`);
	}
	if (arrive.pixels >= MIN_PIXELS) {
		const full = arrive.curve.at(-1);
		const up = Math.max(...steps(arrive.curve)) / full;
		check(up <= MAX_STEP, `${label}: what arrives fades in`, `largest step up in one frame ${up.toFixed(2)} of full; ${shape(arrive.curve, full)}`);
	} else if (expect.includes('arrive')) console.log(`skip ${label}: what arrives fades in  (${arrive.pixels} arriving pixels)`);
	if (leave.pixels >= MIN_PIXELS) {
		// When the whole layer goes, its own alpha is judged: points stacked on a
		// pixel keep it near full until that alpha is low, so coverage measures
		// how dense the data is.
		const curve = expect.includes('layer') ? r.layer : leave.curve;
		const full = curve[0];
		const down = -Math.min(...steps(curve)) / full;
		check(down <= MAX_STEP, `${label}: what leaves fades out`, `largest step down in one frame ${down.toFixed(2)} of full; ${shape(curve, full)}`);
	} else if (expect.includes('must leave')) check(false, `${label}: the points leave`, `${leave.pixels} leaving pixels`);
	else if (expect.includes('leave')) console.log(`skip ${label}: what leaves fades out  (${leave.pixels} leaving pixels)`);
}

async function main({ page, check }) {
	await page.setViewport(VIEW);
	await page.goto(`${BASE}/api/devices`);
	const devices = await api(page, '/api/devices');
	const seeded = devices.some((d) => d.serverId === 'smoke');
	if (!seeded) console.log('note the smoke_seed.sql devices are not there: the map is measured at its default view');
	await page.goto(`${BASE}/map${seeded ? `?${SEED_VIEW}` : ''}`, { waitUntil: 'networkidle2', timeout: 60000 });
	await page.waitForFunction(() => window.__kalaMap?.isStyleLoaded(), { timeout: 60000, polling: 300 });

	// Every device on, the longest range: the fullest map the page can show.
	if (!(await page.$('.device-panel'))) await page.click('[aria-label="Toggle devices"]');
	await page.waitForSelector('.device-item input[type="checkbox"]', { timeout: 30000 });
	// The panel's own tick-all box: unticked or half-ticked, one click ticks every device shown.
	const allOn = `() => { const all = document.querySelector('[aria-label="Tick or untick all devices shown"]'); if (!all.checked) all.click(); }`;
	const allOff = `() => { const all = document.querySelector('[aria-label="Tick or untick all devices shown"]'); if (all.checked) all.click(); }`;
	const restOff = `() => { for (const box of [...document.querySelectorAll('.device-item input[type="checkbox"]')].slice(1)) if (box.checked) box.click(); }`;
	await page.evaluate(`(${allOn})()`);
	await page.waitForSelector('.tr-dates .km-bar button');
	const preset = (label) => `() => [...document.querySelectorAll('.tr-dates .km-bar button')].find((b) => b.textContent.trim() === '${label}').click()`;
	await page.evaluate(install);
	const step = (action) => page.evaluate(`(${record})(${JSON.stringify(String(action))}, ${JSON.stringify(String(settled))})`);
	await step(preset('All'));
	const boxes = await page.evaluate(() => document.querySelectorAll('.device-item input[type="checkbox"]').length);

	// The tiles reload with fewer points, then with more.
	judge(check, 'range All -> 7 days', await step(preset('7 days')), ['leave']);
	judge(check, 'range 7 days -> All', await step(preset('All')), ['arrive']);
	judge(check, 'range All -> 7 days -> All, the second a few frames after the tiles', await step(twice), []);
	if (boxes > 1) {
		judge(check, 'every device but the first off', await step(restOff), ['leave']);
		judge(check, 'every device on again', await step(allOn), ['arrive']);
	} else console.log('skip every device but the first off and on again  (one device in the list)');

	// Another tile level: the level shown stays drawn until the new one is opaque, then goes.
	const zoom = (by) => `() => window.__kalaMap.jumpTo({ zoom: window.__kalaMap.getZoom() + ${by} })`;
	judge(check, 'zoom out one level', await step(zoom(-1)), []);
	judge(check, 'zoom in two levels', await step(zoom(2)), []);
	judge(check, 'zoom out one level, to the first one (cached)', await step(zoom(-1)), []);

	// Tiles that come back empty: no new content is drawn, so the old points must go on their own.
	if (seeded) {
		await step(`() => window.__kalaMap.jumpTo(${JSON.stringify(SEED_OLD_ONLY)})`);
		judge(check, 'range All -> 7 days over the older track alone (the tiles empty)', await step(preset('7 days')), ['must leave']);
		await step(preset('All'));
	}

	// Every device off: the layer itself goes (fade.ts deckFader).
	judge(check, 'every device off', await step(allOff), ['leave', 'layer']);
}

// Some ten minutes on a loaded machine, and the tiles need the session to the end.
run(main, { viewport: VIEW, sessionMinutes: 60 });
