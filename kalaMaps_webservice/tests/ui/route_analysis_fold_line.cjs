#!/usr/bin/env node
// Route analysis on a recorded drive: each time fold (minute-of-hour, 24h, week)
// carries the drive's own white line (#fff, 2 px stroke) inside the plot area.
// Runs for a phone and a car; one screenshot per fold
// in tests/ui/out/. Usage: node tests/ui/route_analysis_fold_line.cjs [base]
const fs = require('fs');
const path = require('path');
const ui = require('./harness.cjs');

const OUT = path.join(__dirname, 'out');
// Plot margins of drawChart (CHART_ML/MR/MT/MB in the page), in CSS px.
const MARGIN = { l: 40, r: 8, t: 6, b: 30 };
/** The fold buttons' desktop labels (FOLD_BUTTONS in the page). */
const FOLDS = ['Minute-of-hour', '24h', 'Week'];
/** A 2 px line across a drive is far above this; the plot's heat colours hold no pure white. */
const MIN_WHITE_PX = 40;

/** Pure-white pixels of the fold canvas inside the plot area. */
const whitePixels = (page, m) =>
	page.evaluate((m) => {
		const c = document.querySelector('canvas.chart-canvas');
		if (!c) return null;
		const dpr = c.width / c.clientWidth;
		const x0 = Math.round(m.l * dpr);
		const y0 = Math.round(m.t * dpr);
		const w = c.width - Math.round((m.l + m.r) * dpr);
		const h = c.height - Math.round((m.t + m.b) * dpr);
		const d = c.getContext('2d').getImageData(x0, y0, w, h).data;
		let n = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i] === 255 && d[i + 1] === 255 && d[i + 2] === 255) n++;
		return n;
	}, m);

ui.run(async ({ page, check, base }) => {
	fs.mkdirSync(OUT, { recursive: true });
	for (const id of ui.DEVICE_IDS) {
		const d = await ui.newestDrive(page, id);
		if (!check(!!d, `device ${id}: a drive of 24 h or less in its last active week`)) continue;
		try {
			await page.goto(`${base}/statistics/route-analysis?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			for (const label of FOLDS) {
				const tag = `device ${id} fold "${label}"`;
				// The fold buttons join the Device / Route pair only once the linked trip has loaded.
				await page.waitForFunction(
					(label) => [...document.querySelectorAll('.btn-group .btn')].some((b) => b.textContent.trim() === label),
					{ timeout: 30000 },
					label
				);
				await page.evaluate((label) => {
					[...document.querySelectorAll('.btn-group .btn')].find((b) => b.textContent.trim() === label)?.click();
				}, label);
				await page.waitForSelector('canvas.chart-canvas', { timeout: 30000 });
				// The fold's stats arrive after the click; wait until the plot holds more than the background.
				await page.waitForFunction(
					() => {
						const c = document.querySelector('canvas.chart-canvas');
						if (!c) return false;
						const d = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data;
						return !(d[0] === 0x1e && d[1] === 0x1e && d[2] === 0x1e);
					},
					{ timeout: 60000 }
				);
				await ui.sleep(500);
				await page.screenshot({ path: path.join(OUT, `route_analysis_fold_${id}_${label.replace(/\W/g, '')}.png`) });
				const n = await whitePixels(page, MARGIN);
				check(n !== null && n >= MIN_WHITE_PX, `${tag}: white line pixels inside the plot`, `${n} px, need ${MIN_WHITE_PX}`);
			}
		} catch (e) {
			check(false, `device ${id}: stopped`, e instanceof Error ? e.message : String(e));
		}
	}
});
