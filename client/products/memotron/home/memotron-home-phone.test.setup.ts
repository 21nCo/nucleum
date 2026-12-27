import { vi } from "vitest";
import {
  insertNodes,
  upload
} from "@nucleum/features/memory/capture/capture-refusal.test.setup";
import { NoteNotStoredError } from "@nucleum/features/memory/capture/capture-persistence";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  type UserAccount
} from "@nucleum/client/runtime/account/account.type";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";

/** Prepares the phone home of a local account, where uploads work and the store refuses every note. */
export function preparePhoneHome() {
  account.set({ dataMode: UserDataMode.LOCAL } as UserAccount);
  configureProductConfigHost({
    appMenu: [],
    appMenuPt: [],
    homePath: "home",
    homePathPt: "mobilehome"
  });
  configureCommandHost({
    resolveAction: () => null,
    runAction: vi.fn(),
    runResourceAction: vi.fn()
  });
  upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
  insertNodes
    .mockReset()
    .mockRejectedValue(new NoteNotStoredError({ ok: false }));
}
