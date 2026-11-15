#!/usr/bin/env node
// The camera a map page is left with is the one the next page, and Back, open on.
// /map, Replay and Route analysis, each from a fresh load:
// - wheel: a wheel zoom alone (no camera written yet) and a wheel zoom after a
//   drag, then the menu to another map page (desktop: the phone has no wheel);
// - release over a panel: a drag let go over the side panel, then the menu by
//   keyboard, with no mouse move after the release (desktop: a touch ends where it
//   started);
// - Back: a drag, the menu within a second (the camera's URL write waits 5 s), then
//   Back to the page (desktop and phone).
// A camera counts as kept within KEEP_M metres and KEEP_DZ zoom of where it was left.
// Usage: node tests/ui/camera_handover.cjs [base]
const ui = require('./harness.cjs');

const VIEWPORTS = [
	['desktop', { width: 1440, height: 900 }],
	['phone', { width: 390, height: 844, isMobile: true, hasTouch: true }]
];
const PAGES = { map: '/map', replay: '/trip-replay', analysis: '/statistics/route-analysis' };
/** BottomMenu's buttons; Statistics from inside a statistics page opens its menu instead. */
const MENU = { '/map': 'Map', '/trip-replay': 'Replay', '/statistics': 'Statistics' };
/**
 * Where each page is left to: another map page for the wheel and release checks; for
 * Back, a page that writes no camera of its own on leaving (Route analysis' Statistics
 * button opens the tool menu, so Replay).
 */
const NEXT = { '/map': '/trip-replay', '/trip-replay': '/map', '/statistics/route-analysis': '/map' };
const AWAY = { '/map': '/statistics', '/trip-replay': '/statistics', '/statistics/route-analysis': '/trip-replay' };
const BERN = 'longitude=7.4474&latitude=46.948&zoom=13';
const KEEP_M = 50;
const KEEP_DZ = 0.05;

function metres(a, b) {
	const r = (x) => (x * Math.PI) / 180;
	const h =
		Math.sin(r(b.lat - a.lat) / 2) ** 2 +
		Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
	return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

const camera = (page) =>
	page.evaluate(() => {
		const m = window.__kalaMap;
		const c = m.getCenter();
		return { lng: c.lng, lat: c.lat, z: m.getZoom() };
	});

/** "kept" when `got` is within KEEP_M / KEEP_DZ of `want`; the detail says by how much otherwise. */
function compare(check, label, want, got) {
	const m = Math.round(metres(want, got));
	const dz = +(got.z - want.z).toFixed(2);
	check(m <= KEEP_M && Math.abs(dz) <= KEEP_DZ, label, `off by ${m} m, ${dz} zoom`);
}

/** Waits for the map of `path` (a new one when the page was left) to stand still. */
async function arrived(page, path) {
	await page.waitForFunction(
		(p) =>
			location.pathname === p &&
			window.__kalaMap &&
			!window.__kalaMap.__left &&
			window.__kalaMap.getContainer().isConnected,
		{ timeout: 30000, polling: 100 },
		path
	);
	await ui.cameraSettled(page);
}

async function open(page, base, path, query) {
	await page.goto(`${base}${path}${query ? `?${query}` : ''}`, { waitUntil: 'domcontentloaded' });
	await arrived(page, path);
	await ui.sleep(1500);
}

/** Leaves through the menu button, clicked, or focused and pressed with Enter (no pointer event at all). */
async function leave(page, to, byKeyboard = false) {
	await page.evaluate(() => (window.__kalaMap.__left = true));
	const sel = `button.menu-item[aria-label="${MENU[to]}"]`;
	const found = await page.evaluate((s) => {
		const b = [...document.querySelectorAll(s)].find((x) => x.offsetParent !== null);
		if (!b) return false;
		b.focus();
		return true;
	}, sel);
	if (!found) throw new Error(`no visible ${MENU[to]} menu button`);
	if (byKeyboard) await page.keyboard.press('Enter');
	else await page.evaluate((s) => [...document.querySelectorAll(s)].find((x) => x.offsetParent !== null).click(), sel);
	await page.waitForFunction((p) => location.pathname === p, { timeout: 30000 }, to);
}

/** In the page: the free point on the map canvas nearest its centre, or null. */
function freePoint() {
	const r = window.__kalaMap.getCanvas().getBoundingClientRect();
	const cx = r.x + r.width / 2;
	const cy = r.y + r.height / 2;
	const free = [];
	for (let x = r.x + 20; x < r.right - 20; x += 20)
		for (let y = r.y + 20; y < r.bottom - 20; y += 20) {
			const e = document.elementFromPoint(x, y);
			if (e && e.classList.contains('maplibregl-canvas')) free.push({ x, y, d: Math.hypot(x - cx, y - cy) });
		}
	free.sort((a, b) => a.d - b.d);
	return free[0] ?? null;
}

/**
 * A point on the map canvas not under a panel, the dock or the menu. Replay's panel
 * covers the whole map on a phone until a trip is up: it is folded first.
 */
async function canvasPoint(page) {
	let p = await page.evaluate(freePoint);
	if (!p && (await page.$('button.panel-btn.active[title="Trip controls"]'))) {
		await page.click('button.panel-btn.active[title="Trip controls"]');
		await ui.sleep(800);
		p = await page.evaluate(freePoint);
	}
	if (!p) throw new Error('no free point on the map canvas');
	return p;
}

/** A point over the side panel: outside the map container, on a panel's content. */
async function panelPoint(page) {
	const p = await page.evaluate(() => {
		const map = window.__kalaMap.getContainer();
		for (let x = 40; x < 600; x += 20)
			for (let y = 200; y < 700; y += 25) {
				const e = document.elementFromPoint(x, y);
				if (!e || map.contains(e) || e === document.body || e.closest('.bottom-menu')) continue;
				if (e.getBoundingClientRect().width > 0) return { x, y, el: `${e.tagName}.${String(e.className).slice(0, 40)}` };
			}
		return null;
	});
	if (!p) throw new Error('no side panel to release over');
	return p;
}

async function drag(page, phone, to = null) {
	const a = await canvasPoint(page);
	const b = to ?? { x: a.x + (phone ? 120 : 300), y: a.y + (phone ? 60 : 120) };
	if (phone) {
		await page.touchscreen.touchStart(a.x, a.y);
		for (let i = 1; i <= 20; i++) {
			await page.touchscreen.touchMove(a.x + ((b.x - a.x) * i) / 20, a.y + ((b.y - a.y) * i) / 20);
			await ui.sleep(15);
		}
		await ui.sleep(300);
		await page.touchscreen.touchEnd();
	} else {
		await page.mouse.move(a.x, a.y);
		await page.mouse.down();
		await page.mouse.move(b.x, b.y, { steps: 20 });
		await ui.sleep(300);
		await page.mouse.up();
	}
}

async function wheel(page) {
	const a = await canvasPoint(page);
	await page.mouse.move(a.x, a.y);
	await page.mouse.wheel({ deltaY: -400 });
	await ui.sleep(1500);
	await ui.cameraSettled(page);
}

ui.run(async ({ page, check, base }) => {
	for (const [vpName, vp] of VIEWPORTS) {
		await page.setViewport(vp);
		const phone = vpName === 'phone';
		for (const [name, path] of Object.entries(PAGES)) {
			const tag = `${vpName} ${name}`;
			if (!phone) {
				// Wheel only, on a fresh load: nothing has written the camera before.
				await open(page, base, path);
				await wheel(page);
				let left = await camera(page);
				await leave(page, NEXT[path]);
				await arrived(page, NEXT[path]);
				compare(check, `${tag}: a wheel zoom alone is the camera ${NEXT[path]} opens on`, left, await camera(page));

				await open(page, base, path, BERN);
				await drag(page, false);
				await ui.sleep(800);
				await wheel(page);
				left = await camera(page);
				await leave(page, NEXT[path]);
				await arrived(page, NEXT[path]);
				compare(check, `${tag}: a wheel zoom after a drag is the camera ${NEXT[path]} opens on`, left, await camera(page));

				// Release over the panel, then the menu from the keyboard: no mouse move after the release.
				await open(page, base, path, BERN);
				const over = await panelPoint(page);
				await drag(page, false, over);
				await ui.sleep(300);
				left = await camera(page);
				await leave(page, NEXT[path], true);
				await arrived(page, NEXT[path]);
				compare(
					check,
					`${tag}: a drag released over the panel (${over.el}) is the camera ${NEXT[path]} opens on`,
					left,
					await camera(page)
				);
			}

			// Drag, leave within a second, then Back.
			await open(page, base, path, BERN);
			await drag(page, phone);
			await ui.sleep(500);
			const left = await camera(page);
			await leave(page, AWAY[path]);
			if (AWAY[path] !== '/statistics') await arrived(page, AWAY[path]);
			else await ui.sleep(1500);
			await page.goBack({ waitUntil: 'domcontentloaded' });
			await arrived(page, path);
			compare(check, `${tag}: Back after leaving within 1 s of a drag opens where it was left`, left, await camera(page));
		}
	}
});
