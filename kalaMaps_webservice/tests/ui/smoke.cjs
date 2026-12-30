#!/usr/bin/env node
// Smoke test of the pages that draw the map, against a running webservice: each
// page loads, the map has a WebGL canvas, the track tiles are decoded by the
// app's own worker, every overlay switches on and off, and none of it logs an
// error or contacts a host other than the app and its base map. Unit tests, the
// type check and the build all pass while the map itself is broken; this is the
// check that looks at the page. A stack with no data needs smoke_seed.sql first.
// Usage: node tests/ui/smoke.cjs [base]
const ui = require('./harness.cjs');

/** Hosts a page may contact besides its own: the base map (MAP_STYLE_URL in src/lib/publicConfig.ts). */
const OUTSIDE_OK = ['tiles.openfreemap.org'];
/** The camera over the track smoke_seed.sql draws. Recorded data elsewhere is checked at the default view as well. */
const SEED_VIEW = 'longitude=4.9&latitude=52.25&zoom=9';
/** The overlays of the layers panel (MapWorkspace's data-layer rows). */
const OVERLAYS = ['heat', 'fog', 'traffic'];

ui.run(async ({ page, check, base }) => {
	const own = new URL(base).host;
	/** What the page did since the last reset(). */
	let seen;
	const reset = () => (seen = { errors: [], failed: [], outside: new Set(), tiles: [], worker: [] });
	reset();
	page.on('console', (m) => m.type() === 'error' && seen.errors.push(m.text().slice(0, 200)));
	page.on('pageerror', (e) => seen.errors.push(String(e).slice(0, 200)));
	page.on('response', (r) => {
		const u = new URL(r.url());
		if (u.protocol === 'data:' || u.protocol === 'blob:') return;
		if (u.host !== own) {
			if (!OUTSIDE_OK.includes(u.host)) seen.outside.add(u.host);
			return;
		}
		if (r.status() >= 400) seen.failed.push(`${r.status()} ${u.pathname}`);
		if (u.pathname.startsWith('/api/v1/mvt/')) seen.tiles.push(r.status());
		if (/mvt-worker/.test(u.pathname)) seen.worker.push(r.status());
	});
	page.on('requestfailed', (r) => {
		const u = new URL(r.url());
		if (u.host !== own && !OUTSIDE_OK.includes(u.host)) seen.outside.add(u.host);
	});
	/** The three checks every page gets. */
	const clean = (name) => {
		check(seen.errors.length === 0, `${name}: no console or page error`, seen.errors.slice(0, 3).join(' | '));
		check(seen.failed.length === 0, `${name}: no failed request to the app`, seen.failed.slice(0, 5).join(', '));
		check(seen.outside.size === 0, `${name}: no host contacted besides the app and the base map`, [...seen.outside].join(', '));
	};

	// ── /map over the seeded track, every device selected ──
	const devices = await (async () => {
		await page.goto(`${base}/api/devices`);
		return ui.api(page, '/api/devices');
	})();
	const seeded = devices.some((d) => d.serverId === 'smoke');
	if (!seeded) console.log('note the smoke_seed.sql device is not there: the map is checked at its default view');
	reset();
	await page.goto(`${base}/map${seeded ? `?${SEED_VIEW}` : ''}`, { waitUntil: 'networkidle2' });
	await ui.cameraSettled(page);
	const gl = await page.evaluate(() => {
		const c = document.querySelector('.maplibregl-canvas');
		return !!c && c.width > 0 && !!(c.getContext('webgl2') || c.getContext('webgl'));
	});
	check(gl, '/map: the map has a WebGL canvas');
	if (!(await page.$('.device-panel'))) await page.click('[aria-label="Toggle devices"]');
	await page.waitForSelector('.device-item input[type="checkbox"]', { timeout: 30000 });
	// The panel's own tick-all box: unticked or half-ticked, one click ticks every device shown.
	await page.evaluate(() => {
		const all = document.querySelector('[aria-label="Tick or untick all devices shown"]');
		if (!all.checked) all.click();
	});
	await ui.sleep(8000);
	if (devices.length) {
		check(
			seen.tiles.length > 0 && seen.tiles.every((s) => s === 200 || s === 204),
			'/map: the track tiles answer',
			`${seen.tiles.length} tiles, statuses ${[...new Set(seen.tiles)].join(',')}`
		);
		check(
			seen.worker.length > 0 && seen.worker.every((s) => s === 200),
			"/map: the tile worker is the app's own",
			`${seen.worker.length} request(s)`
		);
	}
	clean('/map with tracks');

	// ── each overlay on, then off ──
	await page.click('[aria-label="Toggle layers"]');
	await page.waitForSelector('.layers-panel [data-layer]', { timeout: 30000 });
	for (const name of OVERLAYS) {
		const box = `.layers-panel [data-layer="${name}"] input`;
		if (!(await page.$(box))) {
			check(false, `/map: the ${name} overlay has a row in the layers panel`);
			continue;
		}
		reset();
		await page.click(box);
		await ui.sleep(6000);
		const on = await page.$eval(box, (b) => b.checked);
		await page.click(box);
		await ui.sleep(1500);
		check(on, `/map: the ${name} overlay switches on`);
		clean(`/map ${name} overlay`);
	}

	// ── the other pages that hold a map or the device list ──
	for (const path of ['/trip-replay', '/insights', '/settings/devices', '/settings/data']) {
		reset();
		await page.goto(base + path, { waitUntil: 'networkidle2' });
		await ui.sleep(3000);
		check(page.url().startsWith(base + path), `${path}: the page opens`, page.url());
		clean(path);
	}
});
