import "fake-indexeddb/auto";
import "./CmdResults.test.mocks";
import { fireEvent, render } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Action } from "@nucleum/client/config/action.enum";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { destroyNucleumDatafn, initializeNucleumDatafn } from "@nucleum/datafn/datafn.store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import modalEvent from "@nucleum/shell/overlays/modal.store";
import { postJson } from "../../../services/account/src/testing/interface-requests";
import { startMemorySyncServer } from "../../../services/account/src/testing/memory-sync-server";
import { stubCommandBarBrowser } from "./CommandBar.test.browser";
import CommandBar from "./CommandBar.svelte";

const FIRST = "test-first";
const SECOND = "test-second";

type Owner = typeof FIRST | typeof SECOND;

/** The sync server as each signed-in user reaches it. */
let servers: Record<Owner, Awaited<ReturnType<typeof startMemorySyncServer>>>;
let signedIn: Owner;
let saves: { account: string | null; status: number }[];

/** Labels of the notes the server holds for `owner`. */
async function storedLabels(owner: Owner) {
  const response = await postJson(servers[owner].router.handle, "/datafn/query", {}, {
    resource: "node", version: 1
  });
  expect(response.status).toBe(200);
  const { result } = await response.json();
  return result.data.map(({ label }: { label: string }) => label);
}

beforeAll(stubCommandBarBrowser);

beforeEach(async () => {
  signedIn = FIRST;
  saves = [];
  servers = {
    [FIRST]: await startMemorySyncServer(FIRST),
    [SECOND]: await startMemorySyncServer(SECOND)
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const account = request.headers.get("x-nucleum-account");
    const response = await servers[signedIn].router.handle(request);
    if (new URL(request.url).pathname === "/datafn/mutation") saves.push({ account, status: response.status });
    return response;
  });
  appStore.initializeProductInformation({ product: Product.NUCLEUM, env: "dev" });
  await initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.CLOUD, userId: FIRST },
    dapId: "test-device",
    env: `test-${crypto.randomUUID()}`,
    isOfflinabilityEnabled: false
  });
});

afterEach(async () => {
  await destroyNucleumDatafn();
  await Promise.all(Object.values(servers).map((server) => server.close()));
  toasts.reset();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the text of a note the server refuses, and saves it once it is accepted", async () => {
  const hide = vi.spyOn(modalEvent, "hide").mockImplementation(() => {});
  const bar = render(CommandBar);
  const input = bar.getByTestId("command-bar-input") as HTMLInputElement;
  await fireEvent.input(input, { target: { value: "`Buy milk" } });
  signedIn = SECOND;
  await fireEvent.keyDown(input, { key: "Enter" });

  await vi.waitFor(() => expect(get(toasts)).toEqual([
    expect.objectContaining({ type: AlertType.ERROR })
  ]), 4000);
  expect(saves).toEqual([{ account: `user:${FIRST}`, status: 403 }]);
  expect(await storedLabels(SECOND)).toEqual([]);
  expect(await storedLabels(FIRST)).toEqual([]);
  expect(input.value).toBe("Buy milk");
  expect(input.readOnly).toBe(false);
  expect(bar.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
  expect(hide).not.toHaveBeenCalled();

  signedIn = FIRST;
  await fireEvent.keyDown(input, { key: "Enter" });
  await vi.waitFor(() => expect(hide).toHaveBeenCalledExactlyOnceWith(Action.CMD), 4000);
  expect(await storedLabels(FIRST)).toEqual(["Buy milk"]);
  expect(await storedLabels(SECOND)).toEqual([]);
});
