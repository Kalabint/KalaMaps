import { alarmCounts, type DriveAlarm } from '$lib/shared/driveAlarms';
import { formatValue } from './values';

export const alarmLabel = (alarm: string): string => formatValue('alarm', alarm) ?? alarm;

/** "Hard braking · 43 km/h"; "~" where the speed is read between stored fixes. */
export function alarmText(a: DriveAlarm): string {
	const speed = a.kmh === null ? '' : ` · ${a.noted ? '~' : ''}${Math.round(a.kmh)} km/h`;
	return alarmLabel(a.alarm) + speed;
}

/** One alarm in full, several as "2 × Hard braking, 1 × Hard cornering". */
export const alarmsText = (list: DriveAlarm[]): string =>
	list.length === 1
		? alarmText(list[0])
		: alarmCounts(list)
				.map(([alarm, n]) => `${n} × ${alarmLabel(alarm)}`)
				.join(', ');
