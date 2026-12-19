// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces
declare global {
	/** True only in `vite dev` with `ITERBAR=1`, where the Iterbar dev controls register. */
	const __ITERBAR_DEV_CONTROLS__: boolean;
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface Platform {}
	}
}

export {};
