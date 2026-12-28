/**
 * The session user's places, as /api/places lists them: read when the first
 * surface asks, read again after all of them have gone, and emptied then, so
 * that another account never sees them. Never used on a share link's page.
 */
import { writable } from 'svelte/store';
import {
	placeAt,
	type Circle,
	type DismissedPlace,
	type NamedPlace,
	type PlaceInput
} from '$lib/utils/places';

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

async function request(method: string, url: string, body?: object): Promise<Response> {
	const res = await fetch(url, {
		method,
		headers: body && { 'content-type': 'application/json' },
		body: body && JSON.stringify(body)
	});
	if (!res.ok) {
		const e = (await res.json().catch(() => null)) as { message?: string } | null;
		throw new Error(e?.message ?? `HTTP ${res.status}`);
	}
	return res;
}

async function send(method: string, url: string, body?: PlaceInput): Promise<void> {
	await request(method, url, body);
	await loadPlaces();
}

export const savePlace = (id: number | null, input: PlaceInput) =>
	id === null ? send('POST', '/api/places', input) : send('PUT', `/api/places/${id}`, input);

export const removePlace = (id: number) => send('DELETE', `/api/places/${id}`);

/**
 * Names several spots, one after the other; the list is read once at the end.
 * `ids` are those made, so that they can be taken back, also after a failure.
 */
export async function savePlaces(
	inputs: readonly PlaceInput[]
): Promise<{ ids: number[]; error: string | null }> {
	const ids: number[] = [];
	let error: string | null = null;
	try {
		for (const input of inputs) {
			const res = await request('POST', '/api/places', input);
			ids.push(((await res.json()) as { place: NamedPlace }).place.id);
		}
	} catch (e) {
		error = e instanceof Error ? e.message : String(e);
	}
	await loadPlaces();
	return { ids, error };
}

export async function removePlaces(ids: readonly number[]): Promise<void> {
	try {
		for (const id of ids) await request('DELETE', `/api/places/${id}`);
	} finally {
		await loadPlaces();
	}
}

// The dismissed spots are the places page's alone: it holds the list itself.

export async function loadDismissed(): Promise<DismissedPlace[]> {
	const res = await request('GET', '/api/places/dismissed');
	return ((await res.json()) as { dismissed: DismissedPlace[] }).dismissed;
}

export async function dismissSpot({ lat, lon, radiusM }: Circle): Promise<DismissedPlace> {
	const res = await request('POST', '/api/places/dismissed', { lat, lon, radiusM });
	return ((await res.json()) as { dismissed: DismissedPlace }).dismissed;
}

export async function restoreSpots(ids: readonly number[]): Promise<void> {
	for (const id of ids) await request('DELETE', `/api/places/dismissed/${id}`);
}

export interface SheetOpen {
	lat: number;
	lon: number;
	place?: NamedPlace;
	/** What a new place's fields start with: a suggestion, not yet saved. */
	draft?: Partial<Pick<PlaceInput, 'name' | 'icon' | 'radiusM'>>;
}

/** The point the naming sheet is open for, or the place it edits; null = closed. */
export const placeSheet = writable<SheetOpen | null>(null);

/** Opens the sheet where a place is met: on the place the point lies in, else for a new one. */
export async function nameSpot(lat: number, lon: number): Promise<void> {
	const held = await loadPlaces();
	const place = held ? placeAt(held, lat, lon) : null;
	placeSheet.set({ lat, lon, place: place ?? undefined });
}
