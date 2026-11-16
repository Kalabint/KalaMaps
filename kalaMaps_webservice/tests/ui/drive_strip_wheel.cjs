#!/usr/bin/env node
// Drives day strip, desktop: a vertical wheel over it pans it sideways without
// moving the page, and at the strip's end the wheel goes to the page instead.
// A short viewport makes the page (its scrolling <main>) scrollable.
// Usage: node tests/ui/drive_strip_wheel.cjs [base]
const ui = require('./harness.cjs');

ui.run(
	async ({ page, check, base }) => {
		await page.goto(`${base}/statistics/drives`, { waitUntil: 'networkidle2' });
		await page.waitForSelector('.tl-scroll svg', { timeout: 30000 });
		const st = () =>
			page.evaluate(() => {
				const s = document.querySelector('.tl-scroll');
				let sc = document.querySelector('.tl-scroll').parentElement;
				while (sc && getComputedStyle(sc).overflowY !== 'auto') sc = sc.parentElement;
				return { left: s.scrollLeft, max: s.scrollWidth - s.clientWidth, page: sc.scrollTop, pageMax: sc.scrollHeight - sc.clientHeight };
			});
		const wheel = async (dy) => {
			await page.mouse.wheel({ deltaY: dy });
			await ui.sleep(250);
		};
		const box = await (await page.$('.tl-scroll')).boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.evaluate(() => (document.querySelector('.tl-scroll').scrollLeft = 0));
		const a = await st();
		check(a.max > 0, 'strip overflows', `max ${a.max}`);
		check(a.pageMax > 0, 'page scrollable', `pageMax ${a.pageMax}`);
		await wheel(120);
		const b = await st();
		console.log(`scrollLeft ${a.left} -> ${b.left}; page scrollTop ${a.page} -> ${b.page}`);
		check(b.left > a.left && b.page === a.page, 'wheel pans strip, page stays');
		await wheel(-120);
		const c = await st();
		check(c.left < b.left && c.page === a.page, 'reverse wheel pans back', `${b.left} -> ${c.left}`);
		await page.evaluate(() => {
			const s = document.querySelector('.tl-scroll');
			s.scrollLeft = s.scrollWidth;
		});
		await ui.sleep(100);
		const d = await st();
		await wheel(120);
		const e = await st();
		console.log(`at end: scrollLeft ${d.left} -> ${e.left}; page scrollTop ${d.page} -> ${e.page}`);
		check(e.left === d.left && e.page > d.page, 'at the end the wheel scrolls the page');
	},
	{ viewport: { width: 1440, height: 260 } }
);
