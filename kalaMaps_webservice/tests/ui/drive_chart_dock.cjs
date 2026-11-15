#!/usr/bin/env node
// The drive chart under /map (plan P4): a drive opened from its link brings the
// band with the chart, the trip framed above it, a marker that follows the
// chart's pointer, and the band gone with the card. Runs for the phone
// and a car, at a desktop and a phone viewport.
// Usage: node tests/ui/drive_chart_dock.cjs [base]
const ui = require('./harness.cjs');

const VIEWPORTS = [
	['desktop', { width: 1440, height: 900 }],
	['phone', { width: 390, height: 700, isMobile: true, hasTouch: true }]
];
/** DriveChart's side margins (ML, MR), px: where its time axis starts and ends. */
const CHART_M = 6;
/** The phone's bottom menu under the band, px (MapWorkspace .map-dock.mobile). */
const MENU_H = 56;

const mapHeight = (page) => page.evaluate(() => window.__kalaMap.getCanvas().clientHeight);
const dockRect = (page) =>
	page.evaluate(() => {
		const r = document.querySelector('.map-dock')?.getBoundingClientRect();
		return r ? { top: r.top, height: r.height } : null;
	});

/** A box of the screen around a lng/lat, as PNG bytes. */
async function boxAt(page, p) {
	const at = await page.evaluate((p) => {
		const m = window.__kalaMap;
		const c = m.getContainer().getBoundingClientRect();
		const q = m.project([p.lng, p.lat]);
		return { x: c.left + q.x, y: c.top + q.y };
	}, p);
	return page.screenshot({ clip: { x: at.x - 16, y: at.y - 16, width: 32, height: 32 } });
}

/** Moves the pointer to `f` of the chart's width; returns the readout and the trip point marked. */
async function pointAt(page, f, series, points) {
	// The band scrolls and the phone's card shares it, so aim at the part of the
	// SVG that is in view (a tall chart's middle can lie below the screen).
	const box = await page.$eval('.map-dock .dc svg', (s) => {
		const r = s.getBoundingClientRect();
		const v = s.closest('.drive-chart').getBoundingClientRect();
		const top = Math.max(r.top, v.top);
		const bottom = Math.min(r.bottom, v.bottom);
		return { left: r.left, width: r.width, y: (top + bottom) / 2 };
	});
	await page.mouse.move(box.left + CHART_M + f * (box.width - 2 * CHART_M), box.y);
	await ui.sleep(400);
	const { readout, x1 } = await page.evaluate(() => ({
		readout: document.querySelector('.map-dock .dc text.axis[text-anchor="middle"]')?.textContent,
		x1: Number(document.querySelector('.map-dock .dc line.cursor')?.getAttribute('x1'))
	}));
	// The fix the chart marks, back from the cursor line's x, then the trip point nearest it.
	const t = series.t;
	const ms = t[0] + ((x1 - CHART_M) / (box.width - 2 * CHART_M)) * (t[t.length - 1] - t[0]);
	let best = points[0];
	for (const p of points) if (Math.abs(p.ts - ms) < Math.abs(best.ts - ms)) best = p;
	return { readout, point: best };
}

ui.run(async ({ page, check, base, token }) => {
	for (const [vpName, vp] of VIEWPORTS) {
		await page.setViewport(vp);
		const phone = vpName === 'phone';
		for (const id of ui.DEVICE_IDS) {
			const d = await ui.newestDrive(page, id);
			if (!check(!!d, `${vpName} device ${id}: a drive of 24 h or less in its last active week`))
				continue;
			const tag = `${vpName} device ${id}`;
			try {
				await page.goto(`${base}/map`, { waitUntil: 'networkidle2' });
				await ui.cameraSettled(page);
				const plainH = await mapHeight(page);

				// The band and its chart.
				await page.goto(`${base}/map?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
				await page.waitForSelector('.map-dock .dc svg', { timeout: 45000 });
				const labels = await page.$$eval('.map-dock .dc text.lab', (ts) =>
					ts.map((t) => t.childNodes[0].textContent.trim())
				);
				check(
					id === 1 ? labels.join(',') === 'Speed' : labels[0] === 'Speed' && labels.length > 1,
					`${tag}: the band shows the chart, ${id === 1 ? 'the speed row alone' : 'speed and engine rows'}`,
					labels.join(', ')
				);
				const cardInBand = await page.evaluate(() => !!document.querySelector('.map-dock .pr-panel'));
				check(
					cardInBand === phone,
					`${tag}: the trip card ${phone ? 'rides in the band' : 'floats over the map'}`
				);
				await ui.cameraSettled(page);
				const dock = await dockRect(page);
				const h = await mapHeight(page);
				const vh = await page.evaluate(() => innerHeight);
				const want = vh - dock.height - (phone ? MENU_H : 0);
				check(
					Math.abs(h - want) <= 1,
					`${tag}: the map is the window less the band`,
					`map ${h} px, window ${vh}, band ${Math.round(dock.height)}`
				);

				// The trip framed above the band.
				const ends = await ui.tripEnds(page, d);
				if (!check(!!ends, `${tag}: the trip resolves through /extent`)) continue;
				const p = await ui.project(page, ends.first, ends.last);
				const above = ([x, y]) => x >= 0 && x <= p.w && y >= 0 && p.top + y < dock.top;
				check(
					above(p.a) && above(p.b),
					`${tag}: the trip's first and last point project above the band`,
					`first ${p.a.map(Math.round)}, last ${p.b.map(Math.round)}, band top ${Math.round(dock.top - p.top)}`
				);

				// The pointer on the chart moves the marker along the track.
				const series = await ui.api(
					page,
					`/api/drives/series?${new URLSearchParams({
						device: d.key,
						from: ends.extent.from,
						to: ends.extent.to
					})}`
				);
				const a = await pointAt(page, 0.25, series, ends.points);
				const aAtA = await boxAt(page, a.point);
				const b = await pointAt(page, 0.75, series, ends.points);
				const aAtB = await boxAt(page, a.point);
				const bAtB = await boxAt(page, b.point);
				await pointAt(page, 0.25, series, ends.points);
				const bAtA = await boxAt(page, b.point);
				check(
					!!a.readout && !!b.readout && a.readout !== b.readout,
					`${tag}: the cursor readout follows the pointer`,
					`${a.readout} -> ${b.readout}`
				);
				check(
					!aAtA.equals(aAtB) && !bAtB.equals(bAtA),
					`${tag}: the marker moves with the pointer (pixels at both trip points change)`
				);

				// Closing the card takes the band with it.
				await page.click('.pr-panel .pr-close');
				await page.waitForFunction(() => !document.querySelector('.map-dock'), { timeout: 10000 });
				await ui.sleep(500);
				const after = await mapHeight(page);
				check(
					Math.abs(after - plainH) <= 1,
					`${tag}: closing the card removes the band and restores the map's height`,
					`${after} px, without a drive ${plainH}`
				);
			} catch (e) {
				check(false, `${tag}: stopped`, e instanceof Error ? e.message : String(e));
			}
		}
	}

	// Over 24 h: no trip of that length exists in the data (the longest 15-min-gap
	// run is under 17 h), so /extent's answer is widened by 25 h here and
	// the client rule is what is checked.
	await page.setViewport(VIEWPORTS[0][1]);
	const d = await ui.newestDrive(page, ui.DEVICE_IDS[0]);
	if (!check(!!d, 'over 24 h: a drive to widen')) return;
	await page.setRequestInterception(true);
	page.on('request', async (req) => {
		if (!req.url().includes('/extent?')) return req.continue();
		const res = await fetch(req.url(), { headers: { cookie: `km_session=${token}` } });
		const body = await res.json();
		if (body.extent)
			body.extent.to = new Date(Date.parse(body.extent.to) + 25 * 3_600_000).toISOString();
		req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
	});
	await page.goto(`${base}/map?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
	await page.waitForSelector('.pr-panel .trip-links', { timeout: 45000 });
	await ui.sleep(1500);
	const band = await page.evaluate(() => !!document.querySelector('.map-dock'));
	check(!band, 'over 24 h (synthetic, /extent widened by 25 h): the trip card and no band');
	await page.setRequestInterception(false);
});
