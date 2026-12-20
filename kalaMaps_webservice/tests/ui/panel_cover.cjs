#!/usr/bin/env node
// Where a loaded trip lands against the open side panel on /map, and what
// closing and opening the panel afterwards does to the camera. Numbers only.
// Usage: NODE_PATH=<puppeteer-core dir> node probe.cjs [base] ; env W,H = window size
const h = require('./harness.cjs');
const VW = +(process.env.W || 1440), VH = +(process.env.H || 900);
const box = (page, pts) => page.evaluate((pts) => {
	const m = window.__kalaMap, c = m.getContainer().getBoundingClientRect();
	let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
	for (const p of pts) { const q = m.project([p.lng ?? p.longitude, p.lat ?? p.latitude]); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
	const s = document.querySelector('.sidebar.panel-open')?.getBoundingClientRect();
	const any = document.querySelector('.sidebar')?.getBoundingClientRect();
	return { x0: Math.round(x0), x1: Math.round(x1), y0: Math.round(y0), y1: Math.round(y1), w: Math.round(c.width), h: Math.round(c.height), panelRight: s ? Math.round(s.right - c.left) : 0, sidebarRight: any ? Math.round(any.right - c.left) : 0, zoom: +m.getZoom().toFixed(2) };
}, pts);
const line = (tag, b) => console.log(`${tag}: track x ${b.x0}..${b.x1} of ${b.w}, open panel to x ${b.panelRight}, zoom ${b.zoom}, under the panel: ${b.panelRight ? Math.max(0, Math.min(b.x1, b.panelRight) - b.x0) : 0} px of ${b.x1 - b.x0}`);
h.run(async ({ page, check, base }) => {
	const d = await h.newestDrive(page, 1);
	if (!check(!!d, 'device 1 has a recent drive')) return;
	const ends = await h.tripEnds(page, d);
	if (!check(!!ends, 'the trip resolves')) return;
	const pts = ends.points;
	// A. /map opened by a drive link: the device panel is open on arrival.
	await page.goto(`${base}/map?${h.tripQuery(d)}`, { waitUntil: 'networkidle2', timeout: 90000 });
	await page.waitForSelector('.pr-panel .pr-grid, .pr-panel .pr-line', { timeout: 30000 });
	await h.cameraSettled(page); await h.sleep(1500); await h.cameraSettled(page);
	let b = await box(page, pts); line('A  /map, trip link, panel as it arrives', b);
	check(b.x0 >= b.panelRight, 'A: the trip lies beside the open panel');
	// B. close the panel: the view pans left by the panel's width, the zoom stays.
	const a = b;
	await page.click('[aria-label="Toggle devices"]');
	await h.sleep(900);
	await h.cameraSettled(page);
	b = await box(page, pts);
	line('B  panel closed', b);
	check(Math.abs(b.zoom - a.zoom) < 0.01 && Math.abs(a.x0 - b.x0 - a.panelRight) <= 2, 'B: closing the panel pans the trip left by the panel width, same zoom', `x0 ${a.x0} -> ${b.x0}, panel ${a.panelRight}, zoom ${a.zoom} -> ${b.zoom}`);
	check(b.x0 >= 0 && b.x1 <= b.w, 'B: the trip is still whole on the map');
	// C. open it again: nothing that was in view goes under it, and the first view is back.
	await page.click('[aria-label="Toggle devices"]');
	await h.sleep(900);
	await h.cameraSettled(page);
	b = await box(page, pts);
	line('C  panel opened again', b);
	check(b.x0 >= b.panelRight, 'C: opening the panel keeps the trip clear of it');
	check(Math.abs(b.x0 - a.x0) <= 2 && Math.abs(b.x1 - a.x1) <= 2 && Math.abs(b.zoom - a.zoom) < 0.01, 'C: the view from before closing is back', `x ${b.x0}..${b.x1} against ${a.x0}..${a.x1}`);
}, { viewport: { width: VW, height: VH } });
