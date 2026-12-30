/** Rules for a phone's name and identifier, shared by the add and edit endpoints. */
export const PHONE_UNIQUE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** The 400 message for a bad name (already trimmed), or null when it is fine. */
export function phoneNameError(name: string): string | null {
	return name.length < 1 || name.length > 100 ? 'Name must be 1-100 characters' : null;
}

/** The 400 message for a bad identifier, or null when it is fine. */
export function phoneUniqueIdError(uniqueId: string): string | null {
	return PHONE_UNIQUE_ID.test(uniqueId)
		? null
		: 'Identifier must be 1-64 characters of letters, digits, . _ -';
}
