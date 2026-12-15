import maplibregl from 'maplibre-gl';
import {
	createAddressSearch,
	MIN_QUERY_CHARS,
	queryKey,
	placeBounds,
	type AddressSearcher,
	type Place
} from '$lib/utils/addressSearch';

/**
 * The map's address search: a button in the map's control group that opens a
 * box, types a place, and hands the picked one to whoever owns the camera.
 *
 * The camera is not touched here. `onPick` is the only way out, and the caller
 * decides how the map moves — through ViewportManager, like every other framing
 * on a map page, so a search cannot fight a gesture or a follow.
 *
 * Everything the search decides (what is sent, what is read out of the answer,
 * when a request may go out) is in addressSearch.ts, which is tested without a
 * DOM. What is left here is the box: building it, opening and closing it, and
 * keeping the keyboard's way through it.
 */

/** How a picked place is framed. A street, not a district: the ceiling only
 *  bites on a place too small to fill the canvas at the fit's own zoom. */
const FIT: { padding: number; maxZoom: number } = { padding: 60, maxZoom: 17 };

/** What a picked place asks the camera for: the box to frame, and how. */
export interface PlacePick {
	bounds: [[number, number], [number, number]];
	fit: { padding: number; maxZoom: number };
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function icon(name: string): HTMLSpanElement {
	const span = el('span', 'material-icons', name);
	span.setAttribute('aria-hidden', 'true');
	return span;
}

export class AddressSearchControl implements maplibregl.IControl {
	private readonly searcher: AddressSearcher = createAddressSearch();
	private root!: HTMLDivElement;
	private toggle!: HTMLButtonElement;
	private panel!: HTMLDivElement;
	private input!: HTMLInputElement;
	private list!: HTMLUListElement;
	private message!: HTMLParagraphElement;
	private places: Place[] = [];

	constructor(private readonly onPick: (pick: PlacePick) => void) {}

	onAdd(_map: maplibregl.Map): HTMLElement {
		this.root = el('div', 'maplibregl-ctrl km-place');

		this.toggle = el('button', 'km-place-open');
		this.toggle.type = 'button';
		this.toggle.title = 'Search for a place';
		this.toggle.setAttribute('aria-label', 'Search for a place');
		this.toggle.append(icon('search'));
		this.toggle.addEventListener('click', () => this.open());

		this.panel = el('div', 'km-place-panel');
		this.panel.hidden = true;

		const bar = el('div', 'km-place-bar');
		this.input = el('input', 'km-place-input');
		this.input.type = 'search';
		this.input.placeholder = 'Search for a place';
		this.input.setAttribute('aria-label', 'Search for a place');
		// The query goes to a third party, so the browser is not to keep it either.
		this.input.setAttribute('autocomplete', 'off');
		this.input.addEventListener('input', () => this.typed());
		this.input.addEventListener('keydown', (event) => {
			// Enter takes the first result when there is one. With none, the search
			// already on its way is the answer, and re-sending would only spend a
			// request of the second.
			if (event.key !== 'Enter' || this.places.length === 0) return;
			event.preventDefault();
			this.pick(this.places[0]);
		});

		const close = el('button', 'km-place-close');
		close.type = 'button';
		close.title = 'Close';
		close.setAttribute('aria-label', 'Close search');
		close.append(icon('close'));
		close.addEventListener('click', () => this.shut());
		bar.append(this.input, close);

		this.list = el('ul', 'km-place-list km-scroll');
		this.list.hidden = true;
		this.message = el('p', 'km-place-note');
		this.message.hidden = true;
		this.panel.append(bar, this.list, this.message);

		this.root.append(this.toggle, this.panel);
		// Escape and the arrow keys are answered wherever inside the box the
		// keyboard is, so they are read on the root and not per field.
		this.root.addEventListener('keydown', this.onKey);
		return this.root;
	}

	onRemove(): void {
		this.root?.removeEventListener('keydown', this.onKey);
	}

	private onKey = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') {
			// The map behind has no use for it either, and neither has a menu
			// further up: this box is what Escape is closing.
			event.preventDefault();
			event.stopPropagation();
			this.shut();
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const results = Array.from(this.list.querySelectorAll<HTMLButtonElement>('button'));
		if (results.length === 0) return;
		const at = results.indexOf(document.activeElement as HTMLButtonElement);
		// Up from the box is the caret going to the start of the text, which is the
		// key's own business and not this list's.
		if (at < 0 && event.key === 'ArrowUp') return;
		event.preventDefault();
		const next =
			event.key === 'ArrowDown' ? (at < 0 ? 0 : Math.min(at + 1, results.length - 1)) : at - 1;
		if (next < 0) this.input.focus();
		else results[next].focus();
	};

	private open(): void {
		this.panel.hidden = false;
		this.toggle.hidden = true;
		this.input.focus();
	}

	private shut(): void {
		this.panel.hidden = true;
		this.toggle.hidden = false;
		this.input.value = '';
		this.setPlaces([]);
		this.setMessage('');
		this.toggle.focus();
	}

	/** One keystroke: what is on screen now is what the box held before. */
	private typed(): void {
		this.setPlaces([]);
		const text = this.input.value.trim();
		// Below the minimum nothing goes out, so the box says why rather than
		// reporting a search that was never made.
		if (text.length < MIN_QUERY_CHARS) {
			this.setMessage(text ? `Type at least ${MIN_QUERY_CHARS} characters.` : '');
			return;
		}
		this.setMessage('');
		void this.search(text);
	}

	private async search(text: string): Promise<void> {
		let found: Place[];
		try {
			found = await this.searcher.search(text);
		} catch {
			if (!this.current(text)) return;
			this.setMessage('Search failed.');
			return;
		}
		if (!this.current(text)) return;
		this.setPlaces(found);
		if (found.length === 0) this.setMessage('No places found.');
	}

	/** Whether `text` is still what the box holds. A newer keystroke has landed
	 *  while this search was out, and its answer is the one the list is for. */
	private current(text: string): boolean {
		return queryKey(text) === queryKey(this.input.value);
	}

	private setPlaces(places: Place[]): void {
		this.places = places;
		this.list.textContent = '';
		for (const place of places) {
			const row = el('button', 'km-place-result');
			row.type = 'button';
			row.title = place.fullName;
			row.textContent = place.name;
			row.addEventListener('click', () => this.pick(place));
			const item = el('li');
			item.append(row);
			this.list.append(item);
		}
		this.list.hidden = places.length === 0;
	}

	private setMessage(text: string): void {
		this.message.textContent = text;
		this.message.hidden = text === '';
	}

	private pick(place: Place): void {
		const bounds = placeBounds(place);
		if (!bounds) {
			this.setMessage('No position for that place.');
			return;
		}
		this.onPick({ bounds, fit: FIT });
		this.shut();
	}
}
