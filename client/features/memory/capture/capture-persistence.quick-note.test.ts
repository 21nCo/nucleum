import { expect, it, vi } from "vitest";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode, UserSessionType } from "@nucleum/client/runtime/account/account.type";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { resolveLocation } from "./capture-location";
import { saveQuickNote } from "./capture-persistence";

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    node: { mutate: vi.fn().mockResolvedValue({ ok: true }) },
    currentNamespace: vi.fn(),
    subscribeClient: vi.fn(() => () => {})
  }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appStore: { addToRecents: vi.fn() }
}));
vi.mock("./capture-location", () => ({ resolveLocation: vi.fn() }));

it.each([{ latitude: 45, longitude: -45, accuracy: 2 }, undefined])(
  "stores an empty-body note with the resolved Capture location (%j)",
  async (location) => {
    vi.mocked(datafn.node.mutate).mockClear();
    vi.mocked(resolveLocation).mockResolvedValue(location);

    const id = await saveQuickNote("Buy milk");

    expect(datafn.node.mutate).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        operation: "insert",
        id,
        record: {
          id,
          metaType: "",
          label: "Buy milk",
          body: "",
          contentType: NodeType.NODULAR_MARKDOWN,
          metadata: { location }
        }
      })
    ]);
  }
);

it.each(["account", "DataFn namespace"] as const)(
  "does not insert the note when the %s changes during location lookup",
  async (source) => {
    const mutate = vi.mocked(datafn.node.mutate);
    const addToRecents = vi.mocked(appStore.addToRecents);
    const previousAccount = account.get();
    const initialAccount = {
      userId: "test-user-a",
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    };
    mutate.mockClear();
    addToRecents.mockClear();
    account.set(initialAccount);
    vi.mocked(resolveLocation).mockImplementationOnce(async () => {
      if (source === "account") {
        account.set({ ...initialAccount, userId: "test-user-b" });
        account.set(initialAccount);
      } else {
        vi.mocked(datafn.currentNamespace).mockReturnValueOnce("user:test-user-b");
        vi.mocked(datafn.subscribeClient).mock.lastCall?.[0](datafn);
      }
      return undefined;
    });

    try {
      await expect(saveQuickNote("Buy milk")).rejects.toThrow("account changed");
      expect(mutate).not.toHaveBeenCalled();
      expect(addToRecents).not.toHaveBeenCalled();
    } finally {
      account.set(previousAccount);
    }
  }
);

it("does not add the note to recents after an account switch during the write", async () => {
  const addToRecents = vi.mocked(appStore.addToRecents);
  const previousAccount = account.get();
  addToRecents.mockClear();
  vi.mocked(datafn.node.mutate).mockImplementationOnce(async () => {
    account.set({
      userId: "test-user-b",
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    });
    return { ok: true } as Awaited<ReturnType<typeof datafn.node.mutate>>;
  });

  try {
    await expect(saveQuickNote("Buy milk")).rejects.toThrow("account changed");
    expect(addToRecents).not.toHaveBeenCalled();
  } finally {
    account.set(previousAccount);
  }
});
