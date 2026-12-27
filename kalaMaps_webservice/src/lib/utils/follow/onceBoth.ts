/** Runs `run` once, when both sides have reported, in whichever order they do. */
export function onceBoth(run: () => void): { map: () => void; data: () => void } {
	let map = false;
	let data = false;
	let done = false;
	const attempt = () => {
		if (done || !map || !data) return;
		done = true;
		run();
	};
	return {
		map: () => {
			map = true;
			attempt();
		},
		data: () => {
			data = true;
			attempt();
		}
	};
}
