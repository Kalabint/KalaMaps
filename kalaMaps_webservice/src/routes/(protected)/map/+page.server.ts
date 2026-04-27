import type { PageServerLoad } from './$types';
import { traccarConfig } from '$lib/config';
import { logger } from '$lib/logger';

export const load: PageServerLoad = async ({ parent, fetch, locals }) => {
	// Get the user data from the parent layout
	const { user } = await parent();

	// Fetch Traccar user settings for map defaults.
	// The OIDC userinfo endpoint only returns standard claims; latitude/longitude/zoom
	// live in the Traccar REST user object (GET /api/users).
	let mapDefaults: { latitude: number | null; longitude: number | null; zoom: number | null } = {
		latitude: null,
		longitude: null,
		zoom: null
	};

	try {
		// user.sub is the Traccar user ID (see OidcResource.java: sub = String.valueOf(user.getId()))
		const userId = user.sub;
		const response = await fetch(`${traccarConfig.apiUrl}/users/${userId}`, {
			headers: {
				Authorization: `Bearer ${locals.traccarToken}`,
				Accept: 'application/json'
			}
		});
		if (response.ok) {
			const traccarUser = await response.json();
			if (traccarUser) {
				const lat = typeof traccarUser.latitude === 'number' ? traccarUser.latitude : null;
				const lon = typeof traccarUser.longitude === 'number' ? traccarUser.longitude : null;
				const zoom = typeof traccarUser.zoom === 'number' && traccarUser.zoom > 0 ? traccarUser.zoom : null;
				// Only use if non-zero (0,0 is Traccar's unconfigured default)
				if (lat !== 0 || lon !== 0) {
					mapDefaults = { latitude: lat, longitude: lon, zoom };
				}
			}
			logger.debug('Fetched Traccar map defaults', { mapDefaults });
		} else {
			logger.warn('Failed to fetch Traccar users for map defaults', { status: response.status });
		}
	} catch (err: any) {
		logger.warn('Error fetching Traccar users for map defaults', { message: err.message });
	}

	return {
		user,
		mapDefaults
	};
};
