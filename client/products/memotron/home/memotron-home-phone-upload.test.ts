import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Element.prototype.animate = (() => ({
    cancel: () => undefined,
    set onfinish(finish: () => void) {
      queueMicrotask(() => finish());
    }
  })) as never;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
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

import {
  insertNodes,
  upload
} from "@nucleum/features/memory/capture/capture-refusal.test.setup";
import {
  ActiveCaptureStore,
  type IActiveCaptureStore
} from "@nucleum/features/memory/capture/capture.store";
import {
  CollectionType,
  type ICollectionThumb
} from "@nucleum/features/collections/collection.type";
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
    upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
    insertNodes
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
    expect(insertNodes).toHaveBeenCalledOnce();

    await tap(await findByRole("button", { name: "Save" }));

    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(2));
  });

  it.each([
    ["a refused file", ["one.pdf"], "1 file selected"],
    ["several files", ["one.pdf", "two.pdf"], "2 files selected"]
  ])(
    "offers no other capture or page while %s can still be saved",
    async (_which, names, shown) => {
      const {
        container,
        findByText,
        findByTestId,
        queryByText,
        queryByTestId
      } = await openUpload();
      await fireEvent.change(
        container.querySelector('input[type="file"][multiple]')!,
        {
          target: {
            files: names.map(
              (name) => new File(["fake"], name, { type: "application/pdf" })
            )
          }
        }
      );
      await findByText(shown);

      expect(queryByText("Record")).toBeNull();
      await waitFor(() =>
        expect(queryByTestId("phone-home-navigator")).toBeNull()
      );
      expect(container.querySelector("#capture-title")).toBeTruthy();

      const uploader = (await findByText(shown)).closest(".border-dashed")!;
      const [goBack] = within(uploader as HTMLElement).getAllByRole("button");
      await fireEvent.click(goBack);

      await findByText("Record");
      await findByTestId("phone-home-navigator");
      expect(queryByText(shown)).toBeNull();
    }
  );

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
    expect(insertNodes.mock.calls[0][0]).toMatchObject([
      { label: "Fake title" }
    ]);
  });

  /** Enters a title, a link and a property for the files that are added next. */
  async function enterDetails(
    container: HTMLElement,
    store: IActiveCaptureStore
  ) {
    const title = container.querySelector<HTMLElement>("#capture-title")!;
    title.textContent = "Fake title";
    await fireEvent.keyUp(title, { key: "e" });
    await store.directLink({
      id: "collection:fake",
      type: CollectionType.TYPED
    } as ICollectionThumb);
    await store.updateProperty({ id: "property:fake", value: "Fake value" });
  }

  async function addFiles(container: HTMLElement, names: string[]) {
    await fireEvent.change(
      container.querySelector('input[type="file"][multiple]')!,
      {
        target: {
          files: names.map(
            (name) => new File(["fake"], name, { type: "application/pdf" })
          )
        }
      }
    );
  }

  const entered = {
    collections: ["collection:fake"],
    propertyValues: [{ id: "property:fake", value: "Fake value" }]
  };
  const savedNodes = () =>
    insertNodes.mock.calls.map(([nodes]) => nodes).flat();

  it.each([
    ["a file", ["one.pdf"], "Fake title"],
    ["several files", ["one.pdf", "two.pdf"], "one.pdf"]
  ])(
    "gives the next file none of the details saved with %s",
    async (_which, names, label) => {
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      const { container, findByRole, findByText } = await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      const writeDraft = vi.spyOn(
        store as unknown as { mergeDraft: () => Promise<unknown> },
        "mergeDraft"
      );
      const removeDraft = vi.spyOn(store, "deletePermanently");
      await enterDetails(container, store);

      await addFiles(container, names);
      if (names.length > 1) {
        await fireEvent.click(await findByRole("button", { name: "Save all" }));
      }
      await waitFor(() => expect(savedNodes()).toHaveLength(names.length));
      expect(savedNodes()[0]).toMatchObject({ ...entered, label });

      await findByText("Select file");
      await waitFor(() =>
        expect(container.querySelector("#capture-title")!.textContent).toBe("")
      );
      expect(removeDraft).toHaveBeenCalledOnce();
      expect(writeDraft.mock.invocationCallOrder.at(-1)).toBeLessThan(
        removeDraft.mock.invocationCallOrder[0]
      );

      await addFiles(container, ["next.pdf"]);
      await waitFor(() => expect(savedNodes()).toHaveLength(names.length + 1));
      expect(savedNodes().at(-1)).toMatchObject({
        label: "next.pdf",
        collections: [],
        propertyValues: []
      });
    }
  );

  it.each([
    ["refused", () => undefined, "1 file selected"],
    [
      "not uploaded",
      () => upload.mockResolvedValueOnce(undefined),
      "Select file"
    ]
  ])(
    "keeps the details of a file that was %s for the next try",
    async (_how, fail, shown) => {
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      const { container, findByText } = await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      await enterDetails(container, store);
      fail();

      await addFiles(container, ["one.pdf"]);

      await waitFor(() => expect(upload).toHaveBeenCalledOnce());
      await findByText(shown);
      await waitFor(() =>
        expect(container.querySelector("#capture-title")!.textContent).toBe(
          "Fake title"
        )
      );
      expect(store.get()).toMatchObject({
        label: "Fake title",
        links: [{ to: "collection:fake" }],
        propertyValues: entered.propertyValues
      });
    }
  );

  it("still focuses the text editor on a tap", async () => {
    const { findByTestId } = render(MemotronHomeOnMobile);
    const editor = await findByTestId("capture-editor");

    getSelection()!.removeAllRanges();

    await tap(editor);

    expect(editor.contains(getSelection()!.anchorNode)).toBe(true);
  });
});
