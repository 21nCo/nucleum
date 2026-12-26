import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";

/** Stands in for the app's global shortcut, which cancels a Space that reaches the window. */
function cancelSpace(event: KeyboardEvent) {
  if (event.key === " ") event.preventDefault();
}

/**
 * Runs each test of the calling suite with the global Space shortcut active
 * and `matchMedia` available. Returns the user who presses the keys.
 */
export function setupFocusKeyboard() {
  beforeEach(() => {
    window.addEventListener("keydown", cancelSpace);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {}
    }));
  });

  afterEach(() => {
    window.removeEventListener("keydown", cancelSpace);
    vi.unstubAllGlobals();
  });

  return userEvent.setup();
}
