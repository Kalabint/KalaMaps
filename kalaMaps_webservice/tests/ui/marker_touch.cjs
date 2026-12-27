#!/usr/bin/env node
// A gesture that starts on a live device marker, against a running webservice
// with at least one device that has a position (two close ones for the group).
// Phone: a swipe moves the map and ends follow, a pinch zooms, a tap selects and
// is not also a map click (no route point), a double tap does not zoom, a tap on
// a group zooms to it, the speed gauge stays off the open card. Desktop: a mouse drag moves the map and selects nothing.
// Usage: node tests/ui/marker_touch.cjs [base]
const ui = require('./harness.cjs');

const PHONE = { width: 390, height: 780, isMobile: true, hasTouch: true };

ui.run(
	async ({ page, check, base }) => {
		const { sleep } = ui;
		/** /map with every marker in view: only what can be seen is on the map. */
		const open = async () => {
			await page.goto(`${base}/map`, { waitUntil: 'networkidle2' });
			await ui.cameraSettled(page);
			await page.evaluate(() => window.__kalaMap.jumpTo({ zoom: 1 }));
			await page.waitForSelector('.ldm', { timeout: 30000 });
			await sleep(600);
		};
		const camera = () =>
			page.evaluate(() => {
				const m = window.__kalaMap;
				return { ...m.getCenter(), zoom: m.getZoom() };
			});
		/** There and still there: a framing of the page's own may be in flight. */
		const jump = async (view) => {
			for (let i = 0; i < 8; i++) {
				await page.evaluate((v) => window.__kalaMap.jumpTo(v), view);
				await sleep(600);
				const c = await camera();
				const to = view.center ?? [view.lng, view.lat];
				if (Math.hypot(c.lng - to[0], c.lat - to[1]) < 1e-6 && !(await page.evaluate(() => window.__kalaMap.isMoving())))
					return;
			}
			throw new Error('the camera does not stay where it is put');
		};
		/** The middle of a marker's circle, window px. */
		const dot = async (sel) => {
			await page.waitForSelector(`${sel} .ldm-dot`, { timeout: 30000 });
			return page.evaluate((sel) => {
				const r = document.querySelector(`${sel} .ldm-dot`).getBoundingClientRect();
				return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
			}, sel);
		};
		/** Fingers from `from` to `to`, each a list of points. */
		const cdp = await page.createCDPSession();
		const touches = async (from, to, holdMs = 0) => {
			const send = (type, points) =>
				cdp.send('Input.dispatchTouchEvent', {
					type,
					touchPoints: points.map((p, id) => ({ ...p, id }))
				});
			await send('touchStart', from);
			if (holdMs) await sleep(holdMs);
			for (let i = 1; to && i <= 12; i++) {
				await send(
					'touchMove',
					from.map((p, k) => ({
						x: p.x + ((to[k].x - p.x) * i) / 12,
						y: p.y + ((to[k].y - p.y) * i) / 12
					}))
				);
				await sleep(16);
			}
			await send('touchEnd', []);
			await sleep(900);
		};
		const tap = (p) => touches([p]);
		const swipe = (p) => touches([p], [{ x: p.x, y: p.y - 150 }]);
		/** Where `view`'s centre is drawn now, window px from where it was. */
		const movedPx = (view) =>
			page.evaluate((v) => {
				const m = window.__kalaMap;
				const c = m.getContainer();
				const p = m.project([v.lng, v.lat]);
				return Math.round(Math.hypot(p.x - c.clientWidth / 2, p.y - c.clientHeight / 2));
			}, view);
		const state = () =>
			page.evaluate(() => ({
				card: !!document.querySelector('[data-testid="device-card"]'),
				followed: !!document.querySelector('.ldm.followed'),
				points: document.querySelectorAll('.maplibregl-marker:not(.ldm)').length
			}));

		await open();
		// Over one marker, close enough that no other shares its circle: groups are
		// opened until a single device shows.
		const overMarker = async () => {
			for (let i = 0; i < 6 && !(await page.$('.ldm:not(.ldm-group)')); i++) {
				await page.click('.ldm-group .ldm-dot');
				await ui.cameraSettled(page);
			}
			const at = await page.evaluate(() => {
				const m = window.__kalaMap;
				const r = document.querySelector('.ldm:not(.ldm-group) .ldm-dot').getBoundingClientRect();
				const box = m.getContainer().getBoundingClientRect();
				return m.unproject([r.x + r.width / 2 - box.x, r.y + r.height / 2 - box.y]).toArray();
			});
			await jump({ center: at, zoom: 17.5 });
			await page.waitForSelector('.ldm:not(.ldm-group) .ldm-dot');
			return { center: at, lng: at[0], lat: at[1], zoom: 17.5 };
		};
		const view = await overMarker();
		const ONE = '.ldm:not(.ldm-group)';

		let p = await dot(ONE);
		await swipe(p);
		let moved = await movedPx(view);
		let s = await state();
		check(moved > 100, 'a swipe from a marker moves the map', `${moved} px`);
		check(!s.card && !s.followed, 'and selects nothing');

		await jump(view);
		p = await dot(ONE);
		await touches(
			[p, { x: p.x + 40, y: p.y + 40 }],
			[
				{ x: p.x - 40, y: p.y - 40 },
				{ x: p.x + 80, y: p.y + 80 }
			]
		);
		const pinched = await camera();
		check(pinched.zoom > view.zoom + 0.5, 'a pinch from a marker zooms', `${view.zoom} to ${pinched.zoom.toFixed(2)}`);
		check(!(await state()).card, 'and selects nothing');

		await jump(view);
		await tap(await dot(ONE));
		s = await state();
		check(s.card && s.followed, 'a tap selects the device: card open, followed');
		await sleep(500);
		const under = await page.evaluate(() => {
			const g = document.querySelector('#speed-gauge');
			const c = document.querySelector('[data-testid="device-card"]').getBoundingClientRect();
			const r = g.getBoundingClientRect();
			const hidden = getComputedStyle(g).visibility === 'hidden';
			return { hidden, ok: hidden || !r.height || r.bottom <= c.top || r.right <= c.left, bottom: Math.round(r.bottom), top: Math.round(c.top) };
		});
		check(under.ok, 'the speed gauge stands clear of the open card, or is not drawn', under.hidden ? 'not drawn' : `gauge ends ${under.bottom}, card starts ${under.top}`);

		// Two taps in quick succession: the card's device is let go and picked again.
		await ui.cameraSettled(page);
		const single = await camera();
		const twice = await dot(ONE);
		for (let i = 0; i < 2; i++) {
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [twice] });
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await sleep(80);
		}
		await sleep(1500);
		const doubled = await camera();
		check(Math.abs(doubled.zoom - single.zoom) < 0.1, 'a double tap on a marker does not zoom', `${single.zoom.toFixed(2)} to ${doubled.zoom.toFixed(2)}`);
		if (!(await state()).card) await tap(await dot(ONE));
		await page.click('[aria-label="Close the card"]');
		await sleep(600);
		const before = await camera();
		p = await dot(ONE);
		await swipe(p);
		s = await state();
		moved = await movedPx(before);
		// What a drag does to follow is the camera's rule; a marker's drag is one like
		// any other, so both leave the same behind.
		await sleep(4000);
		const from = await camera();
		await swipe({ x: 100, y: 500 });
		const plain = await state();
		check(
			moved > 100 && s.followed === plain.followed,
			'a swipe from the followed marker moves the map and treats follow as any swipe does',
			`${moved} px, followed ${s.followed}, after a swipe on the empty map ${plain.followed} (${await movedPx(from)} px)`
		);

		await open();
		await jump(view);
		await page.click('[aria-label="Toggle routing"]');
		await sleep(600);
		const had = (await state()).points;
		await tap(await dot(ONE));
		await touches([await dot(ONE)], null, 900);
		s = await state();
		check(s.points === had, 'routing on: a tap and a long press on a marker set no route point', `${had} to ${s.points}`);
		check(!/[?&](from|to)=/.test(page.url()), 'and no drive opens');

		await open();
		await jump({ ...view, zoom: 9 });
		if (!(await page.$('.ldm-group')))
			console.log('note no group at zoom 9: the group checks are left out');
		else {
			const from = await camera();
			await swipe(await dot('.ldm-group'));
			moved = await movedPx(from);
			check(moved > 100, 'a swipe from a group moves the map', `${moved} px`);
			await jump({ center: [from.lng, from.lat], zoom: 9 });
			await tap(await dot('.ldm-group'));
			await ui.cameraSettled(page);
			const zoomed = await camera();
			check(zoomed.zoom > 9.5, 'a tap on a group zooms to it', zoomed.zoom.toFixed(2));
		}

		await page.setViewport({ width: 1440, height: 900 });
		await open();
		await jump(view);
		const still = await camera();
		p = await dot(ONE);
		await page.mouse.move(p.x, p.y);
		await page.mouse.down();
		await page.mouse.move(p.x, p.y - 150, { steps: 12 });
		await sleep(300);
		await page.mouse.up();
		await sleep(900);
		s = await state();
		moved = await movedPx(still);
		check(moved > 100 && !s.card, 'a mouse drag from a marker moves the map and selects nothing', `${moved} px, card ${s.card}`);
	},
	{ viewport: PHONE }
);
