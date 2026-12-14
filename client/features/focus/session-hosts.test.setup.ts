import { vi } from "vitest";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureOverlayHost } from "@nucleum/shell/overlays/modal.store";

/** Installs the overlay host needed before importing the session store. */
export function configureSessionOverlayTestHost() {
  configureOverlayHost({
    onDismiss: vi.fn(),
    openFullscreen: vi.fn(),
    closeFullscreen: vi.fn(),
    resolvePlayer: () => undefined
  });
}

/** Installs fresh session test hosts and returns the command mock for assertions. */
export function configureSessionTestHosts() {
  const runAction = vi.fn();
  configureCommandHost({
    resolveAction: () => null,
    runAction,
    runResourceAction: vi.fn()
  });
  configureSessionOverlayTestHost();
  return runAction;
}
