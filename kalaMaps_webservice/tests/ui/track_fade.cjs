#!/usr/bin/env node
// The track cloud's tile fade-in (src/lib/utils/tileFade.ts) against a running
// webservice. The basemap is hidden over a white background, so a pixel's
// coverage (1 - min(r,g,b)/255, summed over an 11 px square, or its 3 px core,
// on one track point) is the cloud alone, read in the map's own render event
// (the drawing buffer is only valid there). Three changes, each sampled for 1.5 s:
//   a  first load of an area the page never loaded: coverage RISES over ~400 ms,
//      read per rendered frame from navigation start on the real clock.
//   b  zoom across a tile level                    : never BLINKS
//   c  date range 1 year -> All (the tiles reload) : never BLINKS
// Blink = coverage dipping below min(before, settled); the proof's "min coverage"
// rule, with 20% slack for the tiers' different point sets (a patch's coverage differs between two tiers). /map never picks
// the cloud (MapWorkspace: pick = pointRouteMode), so picking is checked on
// route-analysis: deck.pickObject every 50 ms through a zoom across a tile level,
// and a real mouse click on a track point, settled and mid-fade, which must ask
// for the point's trip (/api/trip-replay/<id>/extent) as before. The mid-fade
// click is made with the clock frozen at the tiles' load, alpha 0 for as long as
// the click takes, the worst case for picking.
// Usage: node tests/ui/track_fade.cjs [base]
const { DEVICE_IDS, BASE, run, sleep, newestDrive, tripEnds } = require('./harness.cjs');

const HALF = 5;
const WINDOW_MS = 1500;
const VIEW = { width: 400, height: 300 };

/**
 * In the page: white background with only deck's cloud on it, and a reader of
 * the HALF-px square on the map centre, run on every render. Self-contained
 * (serialised into the page).
 */
function install(HALF) {
	const m = window.__kalaMap;
	const f = (window.__fade = { samples: [], on: true, hidden: false });
	// The clock: 'real', 'step' (1/60 s per render) or 'freeze'. deck's fade reads performance.now.
	const real = performance.now.bind(performance);
	let v = real();
	let mode = 'real';
	performance.now = () => (mode === 'real' ? real() : v);
	window.__clock = (next) => {
		if (next !== 'real' && mode === 'real') v = real();
		mode = next;
	};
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
	const sz = 2 * HALF + 1;
	const buf = new Uint8Array(sz * sz * 4);
	m.on('render', () => {
		if (mode === 'step') v += 1000 / 60;
		if (!f.on || !f.hidden) return;
		const c = m.project(m.getCenter());
		const h = gl.drawingBufferHeight;
		gl.readPixels(Math.round(c.x) - HALF, h - Math.round(c.y) - HALF - 1, sz, sz, gl.RGBA, gl.UNSIGNED_BYTE, buf);
		let sum = 0;
		let core = 0;
		for (let i = 0; i < buf.length; i += 4) {
			const px = (i / 4) % sz;
			const py = Math.floor(i / 4 / sz);
			const cov = 1 - Math.min(buf[i], buf[i + 1], buf[i + 2]) / 255;
			sum += cov;
			if (Math.abs(px - HALF) <= 1 && Math.abs(py - HALF) <= 1) core += cov;
		}
		f.samples.push({ t: performance.now(), cover: sum, core });
	});
}

/** In the page: the cloud's tracks near (x, y), as pointRouteTarget reads them. */
function pickAt(x, y, radius) {
	const info = window.__kalaMap._controls.find((c) => c._deck)._deck.pickObject({ x, y, radius });
	const p = info?.object?.properties;
	return { hit: !!info?.object, cloud: !!info?.layer?.id?.startsWith('device-tracks-mvt'), props: !!p && p.deviceid !== undefined && p.timestamp !== undefined };
}

/**
 * In the page (after install): a track point's own pixel that is not overdrawn,
 * so its coverage is one layer of alpha and a fade shows up in it undiluted:
 * a 3 px square of pixels that all read as one translucent layer, and pick the
 * cloud at its centre. The nearest such square to the map centre.
 */
async function findPoint() {
	const m = window.__kalaMap;
	const deck = m._controls.find((c) => c._deck)._deck;
	const gl = m.painter.context.gl;
	const w = gl.drawingBufferWidth;
	const h = gl.drawingBufferHeight;
	const buf = new Uint8Array(w * h * 4);
	await new Promise((resolve) => {
		m.once('render', () => {
			gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
			resolve();
		});
		m.triggerRepaint();
	});
	const cov = (x, y) => {
		const i = ((h - 1 - y) * w + x) * 4;
		return 1 - Math.min(buf[i], buf[i + 1], buf[i + 2]) / 255;
	};
	// A point's pixels hold one layer at alpha 0.8: dark ones read about 0.65 to 0.8, the overdrawn ones above.
	const single = (x, y) => {
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const v = cov(x + dx, y + dy);
			if (v < 0.5 || v > 0.82) return false;
		}
		return true;
	};
	const c = m.project(m.getCenter());
	const cands = [];
	for (let y = Math.max(2, Math.round(c.y) - 250); y < Math.min(h - 2, Math.round(c.y) + 250); y++) {
		for (let x = Math.max(2, Math.round(c.x) - 250); x < Math.min(w - 2, Math.round(c.x) + 250); x++) {
			if (single(x, y)) cands.push([x, y, Math.hypot(x - c.x, y - c.y)]);
		}
	}
	cands.sort((a, b) => a[2] - b[2]);
	for (const [x, y] of cands.slice(0, 400)) {
		const info = deck.pickObject({ x, y, radius: 0 });
		if (info?.object && info.layer?.id?.startsWith('device-tracks-mvt')) {
			const ll = m.unproject([x, y]);
			return { lng: ll.lng, lat: ll.lat, candidates: cands.length };
		}
	}
	return null;
}

/**
 * Cloud loaded (deck's tileset says so). Read from the layer manager: while a fade runs (for ever, on
 * a frozen clock) DeckGLOverlay hands deck fresh layer instances every frame, and deck.props.layers
 * holds the newest, which has no state until deck's next frame.
 */
const settled = (page) =>
	page.waitForFunction(
		() => {
			const l = window.__kalaMap._controls.find((c) => c._deck)._deck.layerManager.getLayers().find((x) => x.id === 'device-tracks-mvt');
			return l?.state?.tileset?.isLoaded;
		},
		{ timeout: 60000, polling: 300 }
	);

/** Runs `action` in the page, then samples + picks for WINDOW_MS. */
async function observe(page, action, withPicks) {
	return page.evaluate(
		async (actionSrc, win, withPicks, pickSrc, radius) => {
			const f = window.__fade;
			const pick = new Function(`return (${pickSrc})`)();
			const m = window.__kalaMap;
			const c = m.project(m.getCenter());
			m.triggerRepaint();
			await new Promise((r) => setTimeout(r, 300));
			const before = f.samples.at(-1)?.cover ?? 0;
			f.samples = [];
			const t0 = performance.now();
			await new Function(`return (${actionSrc})`)()();
			const picks = [];
			while (performance.now() - t0 < win) {
				if (withPicks) {
					const last = f.samples.at(-1);
					picks.push({ t: performance.now() - t0, cover: last ? last.cover : 0, ...pick(c.x, c.y, radius) });
				}
				await new Promise((r) => setTimeout(r, 50));
			}
			return { before, t0, samples: f.samples.map((s) => ({ t: s.t - t0, cover: s.cover })), picks };
		},
		action.toString(),
		WINDOW_MS,
		withPicks,
		pickAt.toString(),
		15
	);
}

const fmt = (s) => s.map((x) => `${Math.round(x.t)}:${x.cover.toFixed(1)}`).join(' ');

async function main({ page, check }) {
	await page.setViewport(VIEW);
	await page.goto(`${BASE}/api/devices`);
	let drive = null;
	for (const id of DEVICE_IDS) {
		const d = await newestDrive(page, id);
		const ends = d && (await tripEnds(page, d));
		if (ends && Date.now() - ends.first.timestamp < 300 * 86400e3) { drive = { d, ends }; break; }
		if (ends && !drive) drive = { d, ends };
	}
	if (!check(!!drive, 'a drive to stand on')) return;
	const at = drive.ends.first;
	console.log(`drive start ${at.lng.toFixed(5)},${at.lat.toFixed(5)}`);

	// A pixel on a track point: route-analysis picks the cloud, /map does not.
	const openRA = async () => {
		await page.goto(`${BASE}/statistics/route-analysis?src=device`, { waitUntil: 'networkidle2', timeout: 60000 });
		await page.waitForFunction(() => window.__kalaMap?.isStyleLoaded(), { timeout: 60000, polling: 300 });
		await page.waitForFunction(
			() => window.__kalaMap._controls.find((c) => c._deck)?._deck.props.layers.find((x) => x.id === 'device-tracks-mvt')?.props.pickable,
			{ timeout: 30000, polling: 300 }
		);
	};
	await openRA();
	await page.evaluate((at) => window.__kalaMap.jumpTo({ center: [at.lng, at.lat], zoom: 13.5, pitch: 0, bearing: 0 }), at);
	await sleep(3000);
	await settled(page);
	await sleep(1500);
	await page.evaluate(install, HALF);
	const pt = await page.evaluate(findPoint);
	if (!check(!!pt, 'a track point to measure on')) return;
	console.log(`probe point ${pt.lng.toFixed(5)},${pt.lat.toFixed(5)} (${pt.candidates} single-layer pixels in view)`);

	const firstLoad = async (url, label, jump = false) => {
		await page.goto(url, { waitUntil: jump ? 'domcontentloaded' : 'networkidle2', timeout: 60000 });
		if (jump) {
			await page.waitForFunction(() => window.__fade?.hidden && window.__kalaMap.style?._loaded, { timeout: 60000, polling: 50 });
			await page.evaluate((pt) => window.__kalaMap.jumpTo({ center: [pt.lng, pt.lat], zoom: 13.5, pitch: 0, bearing: 0 }), pt);
			await sleep(3000);
			}
		await settled(page);
		// Frames stop once the fade is over: wait for the sample count to hold still.
	for (let n = -1, still = 0; still < 3; ) {
		await sleep(700);
		const now = await page.evaluate(() => window.__fade.samples.length);
		still = now === n ? still + 1 : 0;
		n = now;
	}
	const a = await page.evaluate(() => window.__fade.samples);
	// The fade's start (frame after the first draw) on the probe's tile, from navigation start.
	const start = await page.evaluate((pt) => {
		const l = window.__kalaMap._controls.find((c) => c._deck)._deck.props.layers.find((x) => x.id === 'device-tracks-mvt');
		const t = l.state.tileset.tiles.find((t) => t.isSelected && t.bbox.west <= pt.lng && pt.lng <= t.bbox.east && t.bbox.south <= pt.lat && pt.lat <= t.bbox.north);
		return t?.fade?.start ?? null;
	}, pt);
	const finalA = Math.max(...a.slice(-5).map((s) => s.core));
	const first = a.find((s) => s.core > 0.02 * finalA);
	const full = a.find((s) => s.core >= 0.95 * finalA);
	console.log(`${label}: probe tile fade start ${Math.round(start)} ms from navigation start; frames (ms: cover of 9) ${fmt(a.filter((s) => s.t >= (first?.t ?? 0) - 400).slice(0, 12).map((s) => ({ t: s.t, cover: s.core })))}`);
	check(finalA > 0.3 && !!start, `${label}: the cloud draws on the probe pixel`, `core settled ${finalA.toFixed(2)} of 9`);
	if (first && full && start) {
		const partial = a.filter((s) => s.core > 0.02 * finalA && s.core < 0.95 * finalA).length;
		const back = a.filter((s, i) => i > 0 && s.t >= first.t && s.core < a[i - 1].core - 0.05 * finalA).length;
		// Frames come about every 170 ms under SwiftShader, and a frame's time is after its draw.
		check(first.t - start < 800, `${label}: the first visible frame comes within a frame or two of the fade start`, `${Math.round(first.t - start)} ms after it, ${(first.core / finalA).toFixed(2)} of settled`);
		check(partial >= 1 && full.t - start >= 350, `${label}: coverage rises over about 400 ms`, `${partial} partial frame(s); full ${Math.round(full.t - start)} ms after the start`);
		check(back === 0, `${label}: and does not fall back on the way`, `${back} falling steps`);
	} else check(false, `${label}: rise found`, 'no first/full sample');

	};

	// a: first load. A fresh page at that camera; the sampler goes in as soon as the map exists.
	await page.evaluateOnNewDocument(
		(src, HALF) => {
			const mode = location.pathname === '/map' ? 'real' : location.search.includes('fadefreeze') ? 'freeze' : location.search.includes('fadereal') ? 'real' : null;
			if (!mode) return;
			const tick = () => {
				if (!window.__kalaMap) return requestAnimationFrame(tick);
				new Function(`(${src})(${HALF})`)();
				window.__clock(mode);
			};
			tick();
		},
		install.toString(),
		HALF
	);
	await firstLoad(`${BASE}/map?longitude=${pt.lng}&latitude=${pt.lat}&zoom=13.5&pitch=0&bearing=0`, 'a /map');
	// The same on route-analysis, a fresh page; its camera is moved to the probe as soon as the map is up.
	await firstLoad(`${BASE}/statistics/route-analysis?src=device&fadereal=1`, 'a route-analysis', true);
	await page.goto(`${BASE}/map?longitude=${pt.lng}&latitude=${pt.lat}&zoom=13.5&pitch=0&bearing=0`, { waitUntil: 'networkidle2', timeout: 60000 });
	await settled(page);
	await sleep(1500);
	await page.evaluate(() => (window.__fade.samples = []));

	// b, c: on the loaded page.
	await settled(page);
	await sleep(1500);
	const noBlink = (label, r) => {
		const final = r.samples.at(-1).cover;
		const min = Math.min(...r.samples.map((s) => s.cover));
		const floor = 0.8 * Math.min(r.before, final);
		console.log(`${label} before ${r.before.toFixed(1)} settled ${final.toFixed(1)} min ${min.toFixed(1)} frames ${r.samples.length}: ${fmt(r.samples.slice(0, 16))}`);
		check(r.before > 1 && final > 1, `${label}: the probe pixel is on the cloud before and after`, `${r.before.toFixed(1)} / ${final.toFixed(1)}`);
		check(min >= floor, `${label}: coverage never drops below min(before, settled)`, `min ${min.toFixed(1)} >= ${floor.toFixed(1)}`);
	};
	const b = await observe(page, () => window.__kalaMap.jumpTo({ zoom: 14.5 }), false);
	noBlink('b zoom 13.5 -> 14.5', b);
	await settled(page);
	await sleep(1200);
	const b2 = await observe(page, () => window.__kalaMap.jumpTo({ zoom: 12.5 }), false);
	noBlink('b zoom 14.5 -> 12.5', b2);
	await settled(page);
	await sleep(1200);
	// Back to 13.5: its tiles are in the cache, so nothing loads. They fade in again over the
	// 12.5 tiles, which stay drawn until then (tileFade.ts fadeCachedSwap) instead of a one-frame swap.
	const b3 = await observe(page, () => window.__kalaMap.jumpTo({ zoom: 13.5 }), false);
	noBlink('b zoom 12.5 -> 13.5 (cached tiles)', b3);
	const swap = await page.evaluate((t0) => {
		const l = window.__kalaMap._controls.find((c) => c._deck)._deck.layerManager.getLayers().find((x) => x.id === 'device-tracks-mvt');
		const tiles = l.state.tileset.tiles;
		const shown = tiles.filter((t) => t.isVisible && t.content);
		return {
			shown: shown.length,
			refaded: shown.filter((t) => t.fade?.start >= t0).length,
			held: tiles.filter((t) => !t.isVisible && t.heldUntil >= t0).length,
			z: [...new Set(shown.map((t) => t.index.z))].join(',')
		};
	}, b3.t0);
	check(
		swap.shown > 0 && swap.refaded > 0 && swap.held > 0,
		'b zoom 12.5 -> 13.5 (cached tiles): the cached tiles fade in again over the leaving ones',
		`${swap.refaded}/${swap.shown} shown tiles (z ${swap.z}) faded from the zoom on, ${swap.held} leaving tile(s) held underneath`
	);
	await settled(page);
	await sleep(1200);

	await page.click('[aria-label="Toggle devices"]');
	await page.waitForSelector('.tr-dates .km-bar button');
	await sleep(1000);
	await page.evaluate(() => {
		for (const b of document.querySelectorAll('.tr-dates .km-bar button')) if (b.textContent.trim() === 'All') window.__allBtn = b;
	});
	if (!check(await page.evaluate(() => !!window.__allBtn), 'c: the All preset button exists')) return;
	const c = await observe(page, () => window.__allBtn.click(), false);
	noBlink('c range 1 year -> All', c);
	await page.evaluate(() => (window.__fade.on = false));

	// Picking, on route-analysis: probes through a zoom across a tile level, then real clicks.
	await openRA();
	await page.evaluate((pt) => window.__kalaMap.jumpTo({ center: [pt.lng, pt.lat], zoom: 13.5 }), pt);
	await sleep(3000);
	await settled(page);
	await sleep(1500);
	const c0 = await page.evaluate(() => {
		const m = window.__kalaMap;
		const c = m.project(m.getCenter());
		return { x: c.x, y: c.y };
	});
	await page.evaluate(install, HALF);
	const before = await page.evaluate(pickAt, c0.x, c0.y, 15);
	check(before.hit && before.cloud && before.props, 'picking: settled, the probe finds a track point with device and timestamp', JSON.stringify(before));
	const pz = await observe(page, () => window.__kalaMap.jumpTo({ zoom: 14.5 }), true);
	const seen = pz.picks.filter((p) => p.cover > 0.3);
	const bad = seen.filter((p) => !(p.hit && p.cloud && p.props));
	const finalZ = Math.max(...pz.samples.slice(-5).map((s) => s.cover));
	const mid = pz.picks.filter((p) => p.cover > 0.3 && p.cover < 0.95 * finalZ).length;
	check(seen.length > 0 && bad.length === 0, 'picking: through a zoom across a tile level every probe still finds the track point', `${seen.length - bad.length}/${seen.length} probes with cover above 0.3, ${mid} of them mid-fade; ${pz.picks.length} in window`);

	await page.setRequestInterception(true);
	const extents = [];
	page.on('request', (rq) => {
		if (/\/api\/trip-replay\/\d+\/extent/.test(rq.url())) extents.push(rq.url());
		rq.continue();
	});
	// A frame can take seconds under SwiftShader, and deck answers a click in one: wait for the request, not a fixed time.
	const untilAsked = async () => {
		for (let t = 0; t < 4000 && !extents.length; t += 250) await sleep(250);
	};
	// A press that a slow frame stretches past deck's tap window is no click: press again, as a user would. Returns the presses made.
	let tries = 0;
	const clickUntilAsked = async (x, y) => {
		let n = 0;
		// A live device's marker parked on the probe point would take the click from the map: markers let it through.
		await page.evaluate(() => {
			if (document.getElementById('km-no-marker-hits')) return;
			const st = document.createElement('style');
			st.id = 'km-no-marker-hits';
			st.textContent = '.maplibregl-marker { pointer-events: none !important; }';
			document.head.appendChild(st);
		});
		while (!extents.length && n < 4) {
			n++;
			await page.mouse.click(x, y);
			await untilAsked();
		}
		return n;
	};
	const clickAt = async () => {
		const xy = await page.evaluate(() => {
			const m = window.__kalaMap;
			const c = m.project(m.getCenter());
			const r = m.getContainer().getBoundingClientRect();
			return { x: r.left + c.x, y: r.top + c.y };
		});
		extents.length = 0;
		tries = await clickUntilAsked(xy.x, xy.y);
		return extents.length;
	};
	await settled(page);
	await sleep(1500);
	check((await clickAt()) > 0, 'click: a settled click on a track point asks for its trip', `${tries} press(es)`);
	// Mid-fade, worst case: a fresh page whose clock stands still from the start, so the cloud loaded
	// at the probe is at alpha 0 (nothing to see) for as long as the click takes.
	await page.goto(`${BASE}/statistics/route-analysis?src=device&fadefreeze=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
	await page.waitForFunction(
		() => window.__kalaMap._controls.find((c) => c._deck)?._deck.props.layers.find((x) => x.id === 'device-tracks-mvt')?.props.pickable,
		{ timeout: 30000, polling: 300 }
	);
	await page.evaluate((pt) => window.__kalaMap.jumpTo({ center: [pt.lng, pt.lat], zoom: 13.5 }), pt);
	await sleep(3000);
	await settled(page);
	await sleep(1000);
	const frozen = await page.evaluate(
		(radius) => {
			const m = window.__kalaMap;
			const c = m.project(m.getCenter());
			const info = m._controls.find((x) => x._deck)._deck.pickObject({ x: c.x, y: c.y, radius });
			const r = m.getContainer().getBoundingClientRect();
			return { cover: window.__fade.samples.at(-1)?.cover, hit: !!info?.object, x: r.left + c.x, y: r.top + c.y };
		},
		0
	);
	check(frozen.cover !== undefined && frozen.cover < 0.5, 'click: the clock stands at the tiles load, the cloud is at alpha 0 on the probe', `probe cover ${frozen.cover?.toFixed(2)} of 121`);
	check(frozen.hit, 'click: and deck still picks the point there');
	extents.length = 0;
	const presses = await clickUntilAsked(frozen.x, frozen.y);
	check(extents.length > 0, 'click: a click on a track point at alpha 0 asks for its trip', `${extents.length} extent request(s), ${presses} press(es)`);
}

run(main, { viewport: VIEW });
