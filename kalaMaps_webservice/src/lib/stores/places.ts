/**
 * The session user's places, as /api/places lists them: read when the first
 * surface asks, read again after all of them have gone, and emptied then, so
 * that another account never sees them. Never used on a share link's page.
 */
import { writable } from 'svelte/store';
import { placeAt, type NamedPlace, type PlaceInput } from '$lib/utils/places';

const list = writable<NamedPlace[]>([], () => {
	void loadPlaces();
	return () => list.set([]);
});

export const places = { subscribe: list.subscribe };

/** The list from the server; on a failure the one held stays. */
export async function loadPlaces(): Promise<NamedPlace[] | null> {
	try {
		const res = await fetch('/api/places', { cache: 'no-store' });
		if (!res.ok) return null;
		const body: { places?: NamedPlace[] } = await res.json();
		if (!Array.isArray(body.places)) return null;
		list.set(body.places);
		return body.places;
	} catch {
		return null;
	}
}

async function send(method: string, url: string, body?: PlaceInput): Promise<void> {
	const res = await fetch(url, {
		method,
		headers: body && { 'content-type': 'application/json' },
		body: body && JSON.stringify(body)
	});
	if (!res.ok) {
		const e = (await res.json().catch(() => null)) as { message?: string } | null;
		throw new Error(e?.message ?? `HTTP ${res.status}`);
	}
	await loadPlaces();
}

export const savePlace = (id: number | null, input: PlaceInput) =>
	id === null ? send('POST', '/api/places', input) : send('PUT', `/api/places/${id}`, input);

export const removePlace = (id: number) => send('DELETE', `/api/places/${id}`);

/** The point the naming sheet is open for, or the place it edits; null = closed. */
export const placeSheet = writable<{ lat: number; lon: number; place?: NamedPlace } | null>(null);

/** Opens the sheet where a place is met: on the place the point lies in, else for a new one. */
export async function nameSpot(lat: number, lon: number): Promise<void> {
	const held = await loadPlaces();
	const place = held ? placeAt(held, lat, lon) : null;
	placeSheet.set({ lat, lon, place: place ?? undefined });
}
