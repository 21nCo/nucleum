import type { ClientInit } from "@sveltejs/kit";
import { captureUrlToken } from "@nucleum/extensions/sheet-url-token";

/** Runs before the router starts. */
export const init: ClientInit = () => {
  captureUrlToken();
};
