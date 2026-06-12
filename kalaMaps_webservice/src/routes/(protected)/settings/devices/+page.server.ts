import type { RequestEvent } from '@sveltejs/kit';
import { appQuery } from '$lib/server/storage/appDb';
import { getEffectiveSetting } from '$lib/server/settings';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;

	const r = user.isAdmin
		? await appQuery(
				`SELECT device_id, name, disabled, proc_h3, proc_mobista
				 FROM km_devices_meta ORDER BY device_id`
			)
		: await appQuery(
				`SELECT m.device_id, m.name, m.disabled, m.proc_h3, m.proc_mobista
				 FROM km_devices_meta m
				 JOIN km_device_access a ON a.device_id = m.device_id
				 WHERE a.user_id = $1 ORDER BY m.device_id`,
				[user.id]
			);

	return {
		isAdmin: user.isAdmin,
		devices: r.rows.map((row) => ({
			id: parseInt(row.device_id),
			name: row.name,
			disabled: row.disabled,
			h3: row.proc_h3,
			mobista: row.proc_mobista
		})),
		optInAllowed: {
			h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true,
			mobista: (await getEffectiveSetting('mobista.opt_in_allowed')) === true
		}
	};
};
