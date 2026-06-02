import { writable } from 'svelte/store';

export const searchQuery = writable<string>('');

export function filterDevices<T extends { name?: string }>(devices: T[], query: string): T[] {
	if (!query.trim()) return devices;
	const lowerQuery = query.toLowerCase();
	return devices.filter((device) => device.name?.toLowerCase().includes(lowerQuery));
}
