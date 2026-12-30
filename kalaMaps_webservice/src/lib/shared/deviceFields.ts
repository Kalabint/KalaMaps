/**
 * A device's details. The name is a column of km_devices, the rest are keys of its
 * `attributes` (jsonb; an empty field has no key). KalaMaps keeps them and every reader
 * takes them from there; the Traccar sync fills those marked `sync` for as long as nobody
 * has changed them here (`attributes.edited`, the names of those changed).
 *
 * A further field is a line here and nothing else.
 * Dependency-free: the WebSocket relay (a single-file tsc build) reads the list too.
 */
export interface DeviceField {
	key: string;
	label: string;
	kind: 'text' | 'multiline' | 'category';
	/** Longest value, characters. */
	max: number;
	/** Traccar's device has a field of this name. */
	sync: boolean;
	/** Personal: an access key and an assistant do not get it. */
	personal: boolean;
}

export const DEVICE_FIELDS = [
	{ key: 'name', label: 'Name', kind: 'text', max: 100, sync: true, personal: false },
	{ key: 'phone', label: 'Phone', kind: 'text', max: 40, sync: true, personal: true },
	{ key: 'model', label: 'Model', kind: 'text', max: 100, sync: true, personal: false },
	{ key: 'contact', label: 'Contact', kind: 'text', max: 200, sync: true, personal: true },
	{ key: 'category', label: 'Category', kind: 'category', max: 40, sync: true, personal: false },
	{ key: 'note', label: 'Note', kind: 'multiline', max: 1000, sync: false, personal: true }
] as const satisfies readonly DeviceField[];

export type DeviceFieldKey = (typeof DEVICE_FIELDS)[number]['key'];

/** The details beside the name, as a device list carries them: absent = none. */
export type DeviceDetailValues = Partial<Record<Exclude<DeviceFieldKey, 'name'>, string>>;

/** Values by field; null = none. The name is never null. */
export type DeviceValues = Partial<Record<DeviceFieldKey, string | null>>;

/** The message for a value (already trimmed) that cannot be stored, or null. */
export function deviceFieldError(field: DeviceField, value: string): string | null {
	if (field.key === 'name' && !value) return 'A name is needed';
	return value.length > field.max ? `${field.label}: at most ${field.max} characters` : null;
}
