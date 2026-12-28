#!/usr/bin/env node
// Live delta's "so far vs your groove" on recorded drives fed through the live
// path (harness liveShim, as live_delta.cjs). Two drives that repeat a route at
// a fixed minute of the hour, each started a couple of minutes late: the figure
// falls into the groove and reads late. One drive with no groove on its path:
// the cell says why.
// Usage: node tests/ui/live_delta_groove.cjs [base]
//   KM_SPEEDUP (default 12) feed rate over recorded time; KM_SHOT=<file.png>
//   saves a screenshot of the first drive at its end, the dock scrolled to the
//   spectrum; KM_PHONE=1 runs at 390x844.
const ui = require('./harness.cjs');

const SPEEDUP = Number(process.env.KM_SPEEDUP ?? 12);

/**
 * A phone: a bus ride repeated each hour (27 past traversals start :36-:38),
 * this one from :39. A car: a drive repeated each hour (93 past starts
 * within 4 min of :04), this one from :06. A car: an hour of driving whose path
 * has past traversals but no start minute driven 5 times.
 */
const DRIVES = [
	{ deviceId: 1, from: '2026-11-17T06:38:00Z', to: '2026-11-17T06:55:30Z', groove: true },
	{ deviceId: 30, from: '2026-11-17T09:05:30Z', to: '2026-11-17T09:16:30Z', groove: true },
	{ deviceId: 30, from: '2026-11-14T16:00:00Z', to: '2026-11-14T16:10:00Z', groove: false }
];

function readGroove() {
	const e = document.querySelector('[data-testid="live-delta"] [data-k="groove"]');
	const t = (s) => e?.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
	const d = document.querySelector('[data-testid="live-delta"] [data-k="delta"] .v');
	const len = (sel) => document.querySelector(`.ldc ${sel}`)?.getAttribute('d')?.length ?? 0;
	return {
		river: {
			centre: !!document.querySelector('.ldc line.centre'),
			cells: document.querySelectorAll('.ldc rect.cell').length,
			today: len('path.today') + len('path.today.late') + len('path.today.early'),
			late: len('path.today.late'),
			
			label: document.querySelector('.ldc .river-lbl')?.textContent ?? '',
			note: document.querySelector('.ldc .river-note')?.textContent ?? ''
		},
		k: t('.k'),
		v: t('.v'),
		s: t('.s'),
		late: !!e?.querySelector('.v.lost'),
		delta: d?.textContent.replace(/\s+/g, ' ').trim() ?? ''
	};
}

ui.run(async ({ page, check, base }) => {
	await page.evaluateOnNewDocument(ui.liveShim);
	await page.goto(`${base}/api/devices`);
	const devices = await ui.api(page, '/api/devices');
	let shot = !!process.env.KM_SHOT;
	for (const drive of DRIVES) {
		const dev = devices.find((d) => d.id === drive.deviceId);
		if (!check(!!dev, `device ${drive.deviceId} is visible to the session`)) continue;
		const tag = `device ${drive.deviceId} from ${drive.from}`;
		const fixes = ui.recordedDrive(dev.serverId, drive.deviceId, drive.from, drive.to);
		if (!check(fixes.length > 100, `${tag}: recorded fixes`, `${fixes.length}`)) continue;
		await page.goto(
			`${base}/statistics/live-delta?device=${encodeURIComponent(`${dev.serverId}:${dev.id}`)}`,
			{ waitUntil: 'networkidle2', timeout: 60000 }
		);
		// A fresh browser opens the statistics tool menu over the page (on a phone it
		// covers the dock): pick this tool from it.
		await page.evaluate(() =>
			[...document.querySelectorAll('a, button')]
				.find((e) => /Live delta/.test(e.textContent) && /against all history/.test(e.textContent))
				?.click()
		);
		await page.waitForSelector('[data-testid="live-delta"]', { timeout: 30000 });
		const fed = await ui.feedLive(page, fixes, { speedup: SPEEDUP });
		await ui.sleep(3000);
		const g = await page.evaluate(readGroove);
		console.log(`     ${tag}: fed ${fed}; so far ${g.delta}`);
		console.log(`     ${g.k}: ${g.v}  |  ${g.s}`);
		console.log(`     river ${JSON.stringify(g.river)}`);
		check(g.k === 'So far vs your groove', `${tag}: the groove cell is labelled with its reference`);
		if (drive.groove) {
			check(
				/^\d+ s late$/.test(g.v) && g.late,
				`${tag}: a late start reads late against the groove`,
				g.v
			);
			check(
				/^groove :\d\d:\d\d, n \d+ · you started \+\d+:\d\d · at \d+\.\d km · its IQR \d+ s$/.test(g.s),
				`${tag}: names the groove taken, its n and the start offset`,
				g.s
			);
			check(
				g.river.centre && g.river.cells > 50 && g.river.today > 20,
				`${tag}: the spectrum draws its density cells, the centre line and today's offset`,
				JSON.stringify(g.river)
			);
			check(
				g.river.late > 0 && /^groove :\d\d:\d\d, n \d+/.test(g.river.label),
				`${tag}: today's late stretch is marked, the groove labelled`,
				g.river.label
			);
		} else {
			check(
				g.v === 'no groove' && /past traversals? of this path/.test(g.s),
				`${tag}: no groove, and why`,
				`${g.v} | ${g.s}`
			);
			check(
				g.river.cells === 0 && g.river.note.startsWith('no groove: '),
				`${tag}: no spectrum, the reason in the clock row`,
				g.river.note
			);
		}
		if (shot) {
			shot = false;
			await page.evaluate(() => {
				window.__kalaMap.setZoom(13);
				const ld = document.querySelector('[data-testid="live-delta"]');
				ld.scrollTop = ld.scrollHeight;
			});
			await ui.sleep(2500);
			await page.screenshot({ path: process.env.KM_SHOT });
			console.log(`     screenshot ${process.env.KM_SHOT}`);
		}
	}
}, process.env.KM_PHONE ? { viewport: { width: 390, height: 844 } } : undefined);
