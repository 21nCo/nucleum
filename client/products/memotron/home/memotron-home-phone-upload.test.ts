import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  Element.prototype.animate = (() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
  globalThis.matchMedia = (() => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as never;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return { insertNodes: vi.fn() };
});

vi.mock("@datafn/client", async (importOriginal) => {
  const client = await importOriginal<typeof import("@datafn/client")>();
  return {
    ...client,
    createDatafnClient: (config: object) =>
      client.createDatafnClient({
        storage: new client.MemoryStorageAdapter(),
        ...config
      } as never)
  };
});
vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: async () => [{ id: "file:fake" }] },
  isUploadFailureShown: () => false
}));
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: async () => undefined
}));
vi.mock(
  "@nucleum/features/memory/capture/capture-persistence",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    insertCapturedNodes: mocks.insertNodes
  })
);

import { NoteNotStoredError } from "@nucleum/features/memory/capture/capture-persistence";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  type UserAccount
} from "@nucleum/client/runtime/account/account.type";
import context from "@nucleum/client/runtime/context.store";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";
import MemotronHomeOnMobile from "./MemotronHomeOnMobile.svelte";

const coverName = "Focus capture editor";

/** Taps where `target` is drawn, so the button covering the area takes the tap. */
async function tap(target: HTMLElement) {
  const cover = within(document.body).queryByRole("button", {
    name: coverName
  });
  const isCovered =
    cover?.classList.contains("z-50") && cover.parentElement?.contains(target);
  await fireEvent.click(isCovered ? cover! : target);
}

describe("the capture area of the Memotron phone home", () => {
  beforeEach(() => {
    context.update((current) => ({ ...current, isTouchDevice: true }));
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
    mocks.insertNodes
      .mockReset()
      .mockRejectedValue(new NoteNotStoredError({ ok: false }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function openUpload() {
    const view = render(MemotronHomeOnMobile);
    await fireEvent.click(await view.findByText("File"));
    return { ...view, select: await view.findByText("Select file") };
  }

  it("opens the file picker on the first tap on Select file", async () => {
    const { select } = await openUpload();
    const browse = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => undefined);

    await tap(select);

    expect(browse).toHaveBeenCalledOnce();
  });

  it("saves a refused file again on the first tap on Save", async () => {
    const { container, findByRole, findByText } = await openUpload();
    const input = container.querySelector<HTMLInputElement>(
      'input[type="file"][multiple]'
    )!;
    await fireEvent.change(input, {
      target: {
        files: [new File(["fake"], "fake.pdf", { type: "application/pdf" })]
      }
    });
    await findByText("1 file selected");
    expect(mocks.insertNodes).toHaveBeenCalledOnce();

    await tap(await findByRole("button", { name: "Save" }));

    await waitFor(() => expect(mocks.insertNodes).toHaveBeenCalledTimes(2));
  });

  it("saves a file with the title entered in the upload view", async () => {
    const { container, getByTestId, findByText } = await openUpload();
    expect(getByTestId("phone-home-navigator")).toBeTruthy();
    const title = container.querySelector<HTMLElement>("#capture-title")!;
    const links = within(title.closest("header")!).getByRole("button");
    await fireEvent.click(links);
    expect(container.querySelector("header + div")).toBeTruthy();
    title.textContent = "Fake title";
    await fireEvent.keyUp(title, { key: "e" });

    await fireEvent.change(
      container.querySelector('input[type="file"][multiple]')!,
      {
        target: {
          files: [new File(["fake"], "fake.pdf", { type: "application/pdf" })]
        }
      }
    );

    await findByText("1 file selected");
    expect(mocks.insertNodes.mock.calls[0][0]).toMatchObject([
      { label: "Fake title" }
    ]);
  });

  it("still focuses the text editor on a tap", async () => {
    const { findByTestId } = render(MemotronHomeOnMobile);
    const editor = await findByTestId("capture-editor");

    getSelection()!.removeAllRanges();

    await tap(editor);

    expect(editor.contains(getSelection()!.anchorNode)).toBe(true);
  });
});
