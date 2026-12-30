import { describe, it, expect, vi } from 'vitest';

const popups: { content: HTMLElement; options: { closeButton: boolean }; gone: boolean }[] = [];
vi.mock('maplibre-gl', () => ({
	Popup: class {
		entry;
		constructor(options: { closeButton: boolean }) {
			this.entry = { content: document.createElement('div') as HTMLElement, options, gone: false };
			popups.push(this.entry);
		}
		setLngLat() {
			return this;
		}
		setDOMContent(content: HTMLElement) {
			this.entry.content = content;
			return this;
		}
		addTo() {
			return this;
		}
		on() {}
		remove() {
			this.entry.gone = true;
		}
	}
}));

import { alarmLayer, alarmsAt, createAlarmPopup, placed } from '$lib/utils/alarmMarks';
import type { DriveAlarm } from '$lib/shared/driveAlarms';

const T0 = Date.parse('2026-01-02T10:00:00Z');
const alarm = (s: number, lon: number | null, name = 'hardBraking'): DriveAlarm => ({
	t: T0 + s * 1000,
	alarm: name,
	kmh: 43,
	lat: lon === null ? null : 0,
	lon
});
// 1 degree of longitude is 1000 px.
const map = { project: ([lon]: number[]) => ({ x: lon * 1000, y: 0 }) } as never;
const trip = { serverId: 's', deviceId: 1, from: T0, to: T0 + 60_000 };

describe('alarm marks on the map', () => {
	it('leaves out an alarm without a place', () => {
		expect(placed([alarm(0, null), alarm(1, 1)])).toHaveLength(1);
	});

	it('tells the marks lying on the tapped one with it', () => {
		const all = placed([alarm(0, 1), alarm(1, 1.01), alarm(2, 1.5)]);
		expect(alarmsAt(map, all, all[0])).toEqual([all[0], all[1]]);
		expect(alarmsAt(map, all, all[2])).toEqual([all[2]]);
	});

	it('a tap says name and speed, keeps the click, and links to the same moment', () => {
		const tap = vi.fn();
		const config = alarmLayer(placed([alarm(5, 1)]), { tap, hover: () => {} }) as {
			props: { onClick: (i: object) => boolean };
		};
		expect(config.props.onClick({})).toBe(false);
		expect(config.props.onClick({ object: alarm(5, 1) })).toBe(true);
		expect(tap).toHaveBeenCalledOnce();

		createAlarmPopup().open(map, placed([alarm(5, 1)]), trip, true);
		const { content } = popups.at(-1)!;
		expect(content.querySelector('strong')!.textContent).toBe('Hard braking · 43 km/h');
		const href = content.querySelector('a')!.getAttribute('href')!;
		expect(href).toContain('/insights/drives?device=');
		expect(href).toContain(`&at=${T0 + 5000}`);
	});

	it('a device name is text, never markup', () => {
		createAlarmPopup().open(map, placed([alarm(0, 1, '<img src=x>')]), trip, true);
		expect(popups.at(-1)!.content.querySelector('img')).toBeNull();
	});

	it('a hover goes with the pointer, a tapped popup stays', () => {
		const p = createAlarmPopup();
		p.open(map, placed([alarm(0, 1)]), trip, false);
		p.leave();
		expect(popups.at(-1)!.gone).toBe(true);
		p.open(map, placed([alarm(0, 1)]), trip, true);
		const pinned = popups.at(-1)!;
		p.open(map, placed([alarm(1, 2)]), trip, false);
		p.leave();
		expect(popups.at(-1)).toBe(pinned);
		expect(pinned.gone).toBe(false);
	});
});
