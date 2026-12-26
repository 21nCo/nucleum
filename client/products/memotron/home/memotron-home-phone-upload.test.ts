import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorageAdapter } from "@datafn/client";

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
import * as capturePersistence from "@nucleum/features/memory/capture/capture-persistence";
import { NoteNotStoredError } from "@nucleum/features/memory/capture/capture-persistence";
import { datafn } from "@nucleum/datafn/datafn.store";
import type { INodeThumb } from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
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

  function createFile(name: string) {
    if (!name.endsWith(".md")) {
      return new File(["fake"], name, { type: "application/pdf" });
    }
    const file = new File(["# Example"], name, { type: "text/markdown" });
    return Object.assign(file, { text: async () => "# Example" });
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
    [["one.md"], ["Fake title"]],
    [["one.md", "two.md"], ["one.md", "two.md"]],
    [["one.md", "two.pdf"], ["one.md", "two.pdf"]]
  ])(
    "saves the details of Markdown uploads %j before clearing the form",
    async (names, labels) => {
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      const persistLinks = vi.spyOn(capturePersistence, "persistContentLinks");
      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      const { container, findByRole, findByText } = await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      await enterDetails(container, store);
      await store.directLink({
        id: "node:linked",
        contentType: NodeType.NODULAR_MARKDOWN
      } as INodeThumb);

      await fireEvent.change(
        container.querySelector('input[type="file"][multiple]')!,
        {
          target: {
            files: names.map((name) =>
              name.endsWith(".md")
                ? Object.assign(
                    new File(["# Example"], name, { type: "text/markdown" }),
                    { text: async () => "# Example" }
                  )
                : new File(["fake"], name, { type: "application/pdf" })
            )
          }
        }
      );
      if (names.length > 1) {
        await fireEvent.click(await findByRole("button", { name: "Save all" }));
      }

      await findByText("Select file");
      await waitFor(() =>
        expect(container.querySelector("#capture-title")?.textContent).toBe("")
      );
      const markdownNodes = savedNodes().filter(
        (node) => node.contentType === NodeType.NODULAR_MARKDOWN
      );
      const markdownLabels = labels.filter((_, index) =>
        names[index].endsWith(".md")
      );
      expect(markdownNodes).toEqual(
        markdownLabels.map((label) =>
          expect.objectContaining({ ...entered, label })
        )
      );
      for (const { id } of markdownNodes) {
        expect(persistLinks).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({ in: id, out: "node:linked" })
          ])
        );
      }
    }
  );

  it("persists a new upload title while the saved draft is still being removed", async () => {
    const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    const { container, findByRole, findByText } = await openUpload();
    const savedStore = resolveStore.mock.results.at(-1)!
      .value as IActiveCaptureStore;
    let finishCleanup: () => void = () => undefined;
    const cleanupDraft = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });
    const deleteDraft = savedStore.deletePermanently.bind(savedStore);
    const remove = vi
      .spyOn(savedStore, "deletePermanently")
      .mockImplementation(async () => {
        await cleanupDraft;
        await deleteDraft();
      });
    await enterDetails(container, savedStore);

    try {
      await addFiles(container, ["one.pdf", "two.pdf"]);
      await fireEvent.click(await findByRole("button", { name: "Save all" }));
      await findByText("Select file");
      await waitFor(() => expect(remove).toHaveBeenCalledOnce());

      const nextStore = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      const title = container.querySelector<HTMLElement>("#capture-title")!;
      title.textContent = "Next upload title";
      await fireEvent.keyUp(title, { key: "e" });

      await waitFor(
        async () => {
          const { data } = await datafn.capture.query({
            filters: { id: nextStore.id }
          });
          expect(data[0]?.label).toBe("Next upload title");
        },
        { timeout: 3000 }
      );
      expect(nextStore.id).not.toEqual(savedStore.id);
    } finally {
      finishCleanup();
      await remove.mock.results[0]?.value;
    }

    const { data } = await datafn.capture.query({
      filters: { id: savedStore.id }
    });
    expect(data).toEqual([]);
  });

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

  it.each([
    { names: ["one.pdf"], refusedRelation: "links", uploadCount: 1 },
    {
      names: ["one.pdf", "two.pdf"],
      refusedRelation: "collections",
      uploadCount: 2
    },
    { names: ["one.md"], refusedRelation: "propertyValues", uploadCount: 0 }
  ])(
    "retries a refused $refusedRelation write for $names on the saved notes",
    async ({ names, refusedRelation, uploadCount }) => {
      const persistence = await vi.importActual<typeof capturePersistence>(
        "@nucleum/features/memory/capture/capture-persistence"
      );
      insertNodes.mockImplementation(persistence.insertCapturedNodes);
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      const { container, findByRole, findByText } = await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      const removeDraft = vi.spyOn(store, "deletePermanently");
      await enterDetails(container, store);
      for (const id of ["node:retained-link", "node:retried-link"]) {
        await store.directLink({ id, contentType: NodeType.NODULAR_MARKDOWN } as INodeThumb);
      }
      const refusal = { ok: false, error: "Test refusal" } as never;
      let isRefusing = true;
      if (refusedRelation === "propertyValues") {
        vi.spyOn(capturePersistence, "persistCapturedNodeRelations")
          .mockResolvedValueOnce(refusal);
      } else {
        const target = refusedRelation === "collections" ? "collection:fake" : "node:retried-link";
        vi.spyOn(capturePersistence, "persistContentLinks")
          .mockImplementation(async (entries = []) => {
            const isRefused = (link: { out: string }) =>
              isRefusing && link.out === target;
            const accepted = await persistence.persistContentLinks(
              entries.filter((link) => !isRefused(link))
            );
            return entries.some(isRefused) ? [...accepted, refusal] : accepted;
          });
      }

      const isBatch = names.length > 1;
      const saveButton = isBatch ? "Save all" : "Save";
      if (uploadCount) {
        await addFiles(container, names);
      } else {
        const file = Object.assign(
          new File(["# Example"], names[0], { type: "text/markdown" }),
          { text: async () => "# Example" }
        );
        await fireEvent.change(
          container.querySelector('input[type="file"][multiple]')!,
          { target: { files: [file] } }
        );
      }
      if (isBatch) {
        await fireEvent.click(await findByRole("button", { name: saveButton }));
      }

      const retry = await findByRole("button", { name: saveButton });
      await findByText(isBatch ? "2 files selected" : "1 file selected");
      expect(container.querySelector("#capture-title")?.textContent).toBe(
        "Fake title"
      );
      expect(store.get().links).toHaveLength(3);
      expect(store.get().propertyValues).toEqual(entered.propertyValues);
      expect(removeDraft).not.toHaveBeenCalled();
      const ids = store.get().selectedFiles!.files.map(
        (file) => file.savedNode!.id
      );

      const relations: string[] = ["links.#", "collections.#", "propertyValues.#"];
      const readRelations = (id: string) =>
        datafn.node.select(id, { select: relations });
      const isRefused = (relation: string) => relation === refusedRelation;
      for (const id of ids) {
        const node = await readRelations(id);
        const linked = (node?.links ?? []) as { to: string }[];
        expect(linked.map((link) => link.to).sort()).toEqual(
          isRefused("links")
            ? ["node:retained-link"]
            : ["node:retained-link", "node:retried-link"]
        );
        expect(node?.collections ?? []).toHaveLength(
          isRefused("collections") ? 0 : 1
        );
        expect(node?.propertyValues ?? []).toHaveLength(
          isRefused("propertyValues") ? 0 : 1
        );
      }

      isRefusing = false;
      await fireEvent.click(retry);
      await findByText("Select file");

      expect(upload).toHaveBeenCalledTimes(uploadCount);
      expect(insertNodes).toHaveBeenCalledTimes(names.length);
      expect(removeDraft).toHaveBeenCalledOnce();
      for (const id of ids) {
        expect(await readRelations(id)).toMatchObject({
          links: [expect.anything(), expect.anything()],
          collections: [expect.anything()],
          propertyValues: [expect.anything()]
        });
      }
    }
  );

  /** Sets up an upload whose direct link is refused until the test allows it. */
  async function openUploadWithRefusedLink(names: string[], throws = false) {
    const persistence = await vi.importActual<typeof capturePersistence>(
      "@nucleum/features/memory/capture/capture-persistence"
    );
    insertNodes.mockImplementation(persistence.insertCapturedNodes);
    const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
    const view = await openUpload();
    const store = resolveStore.mock.results.at(-1)!
      .value as IActiveCaptureStore;
    await enterDetails(view.container, store);
    await store.updateProperty({
      id: "property:edited-on-form",
      value: "Earlier form value"
    });
    for (const id of ["node:retried-link", "node:retained-link"]) {
      await store.directLink({
        id,
        contentType: NodeType.NODULAR_MARKDOWN
      } as INodeThumb);
    }
    let refuse = true;
    const linkWrites = vi
      .spyOn(capturePersistence, "persistContentLinks")
      .mockImplementation(async (entries = []) => {
        const refused =
          refuse && entries.some((link) => link.out === "node:retried-link");
        const accepted = await persistence.persistContentLinks(
          refused
            ? entries.filter((link) => link.out !== "node:retried-link")
            : entries
        );
        if (!refused) return accepted;
        if (throws) throw new Error("Test link failure");
        return [
          ...accepted,
          { ok: false, error: "Test link refusal" } as never
        ];
      });
    await fireEvent.change(
      view.container.querySelector('input[type="file"][multiple]')!,
      {
        target: {
          files: names.map((name) =>
            name.endsWith(".md")
              ? Object.assign(
                  new File(["# Example"], name, { type: "text/markdown" }),
                  {
                    text: async () => "# Example"
                  }
                )
              : new File(["fake"], name, { type: "application/pdf" })
          )
        }
      }
    );
    const save = async () => {
      await fireEvent.click(
        await view.findByRole("button", {
          name: names.length === 1 ? "Save" : "Save all"
        })
      );
    };
    if (names.length > 1) await save();
    await view.findByText(
      `${names.length} ${names.length === 1 ? "file" : "files"} selected`
    );
    const ids = store
      .get()
      .selectedFiles!.files.map((file) => file.savedNode!.id);
    return {
      ...view,
      ids,
      store,
      save,
      persistence,
      linkWrites,
      allowLink: () => {
        refuse = false;
      }
    };
  }

  it.each([
    { name: "one.pdf", title: "Corrected title" },
    { name: "one.md", title: "" }
  ])(
    "saves the edited title on the existing $name note",
    async ({ name, title }) => {
      const { container, ids, save, allowLink, findByText } =
        await openUploadWithRefusedLink([name]);
      const input = container.querySelector<HTMLElement>("#capture-title")!;
      input.textContent = title;
      await fireEvent.keyUp(input, { key: "Backspace" });

      allowLink();
      await save();
      await findByText("Select file");

      expect(insertNodes).toHaveBeenCalledOnce();
      expect(upload).toHaveBeenCalledTimes(name.endsWith(".md") ? 0 : 1);
      expect(
        await datafn.node.select(ids[0], { select: ["label"] })
      ).toMatchObject({ label: title || name });
    }
  );

  it("keeps a corrected title for another retry when its write is refused", async () => {
    const { container, ids, save, allowLink, findByText } =
      await openUploadWithRefusedLink(["one.pdf"]);
    const input = container.querySelector<HTMLElement>("#capture-title")!;
    input.textContent = "Corrected title";
    await fireEvent.keyUp(input, { key: "e" });
    const merge = MemoryStorageAdapter.prototype.mergeRecord;
    const writes = vi
      .spyOn(MemoryStorageAdapter.prototype, "mergeRecord")
      .mockImplementation(function (this: MemoryStorageAdapter, ...args) {
        if (args[0] === "node" && args[1] === ids[0]) {
          return Promise.reject(new Error("Test title refusal"));
        }
        return merge.apply(this, args);
      });

    allowLink();
    await save();
    await findByText("1 file selected");
    expect(container.querySelector("#capture-title")?.textContent).toBe(
      "Corrected title"
    );
    expect(
      await datafn.node.select(ids[0], { select: ["label"] })
    ).toMatchObject({ label: "Fake title" });

    writes.mockRestore();
    await save();
    await findByText("Select file");
    expect(
      await datafn.node.select(ids[0], { select: ["label"] })
    ).toMatchObject({ label: "Corrected title" });
  });

  it.each([
    { names: ["one.pdf"], throws: false },
    { names: ["one.md", "two.pdf"], throws: true }
  ])(
    "retries only missing or edited details for $names",
    async ({ names, throws }) => {
      const {
        ids,
        store,
        save,
        allowLink,
        findByText,
        persistence,
        linkWrites
      } = await openUploadWithRefusedLink(names, throws);
      const changedProperty = {
        id: "property:edited-on-form",
        value: "Form edit"
      };
      await store.updateProperty(changedProperty);
      for (const id of ids) {
        await persistence.persistCapturedNodeRelations([
          {
            id,
            propertyValues: [
              { id: "property:fake", value: "Newer saved value" }
            ]
          }
        ]);
      }
      linkWrites.mockClear();

      allowLink();
      await save();
      await findByText("Select file");

      for (const [index, id] of ids.entries()) {
        expect(
          await datafn.node.select(id, {
            select: ["label", "links.#", "propertyValues.#"]
          })
        ).toMatchObject({
          label: names.length === 1 ? "Fake title" : names[index],
          links: [expect.anything(), expect.anything()],
          propertyValues: expect.arrayContaining([
            expect.objectContaining({ value: "Newer saved value" }),
            expect.objectContaining({ value: changedProperty.value })
          ])
        });
      }
      expect(
        linkWrites.mock.calls.flatMap(([links]) =>
          links?.map((link) => link.out)
        )
      ).toEqual(ids.map(() => "node:retried-link"));
      expect(insertNodes).toHaveBeenCalledTimes(names.length);
      expect(upload).toHaveBeenCalledOnce();
    }
  );

  it.each([{ names: ["one.pdf"] }, { names: ["one.md", "two.pdf"] }])(
    "takes back a link and a collection removed from the form after a partly refused save of $names",
    async ({ names }) => {
      const { ids, store, save, allowLink, findByText } =
        await openUploadWithRefusedLink(names);
      const relations = { select: ["id", "links.#", "collections.#"] };
      for (const id of ids) {
        expect(await datafn.node.select(id, relations)).toMatchObject({
          links: [expect.anything()],
          collections: [expect.anything()]
        });
      }
      store.removeDLink("node:retained-link");
      store.removeDLink("collection:fake");

      allowLink();
      await save();
      await findByText("Select file");

      for (const id of ids) {
        const node = await datafn.node.select(id, relations);
        expect(node?.collections ?? []).toEqual([]);
        expect(node?.links).toEqual([
          expect.objectContaining({ to: "node:retried-link" })
        ]);
      }
      expect(insertNodes).toHaveBeenCalledTimes(names.length);
    }
  );

  it.each([
    { how: "deleted", operation: "delete", names: ["one.pdf"] },
    { how: "trashed", operation: "trash", names: ["one.md"] },
    { how: "deleted", operation: "delete", names: ["one.pdf", "two.pdf"] }
  ] as const)(
    "saves $names as new notes when the saved ones were $how",
    async ({ operation, names }) => {
      const { container, ids, save, allowLink, findByText } =
        await openUploadWithRefusedLink([...names]);
      const input = container.querySelector<HTMLElement>("#capture-title")!;
      input.textContent = "Corrected title";
      await fireEvent.keyUp(input, { key: "e" });
      for (const id of ids) await datafn.node.mutate({ operation, id });

      allowLink();
      await save();
      await findByText("Select file");

      const newIds = insertNodes.mock.calls
        .slice(-names.length)
        .map(([nodes]) => [nodes].flat()[0].id);
      for (const [index, id] of newIds.entries()) {
        expect(ids).not.toContain(id);
        expect(
          await datafn.node.select(id, {
            select: [
              "label",
              "contentType",
              "links.#",
              "collections.#",
              "propertyValues.#"
            ]
          })
        ).toMatchObject({
          label: names.length === 1 ? "Corrected title" : names[index],
          contentType: names[index].endsWith(".md")
            ? NodeType.NODULAR_MARKDOWN
            : NodeType.PDF,
          links: [expect.anything(), expect.anything()],
          collections: [expect.anything()],
          propertyValues: [expect.anything(), expect.anything()]
        });
      }
      for (const id of ids) {
        const { data } = await datafn.node.query({ filters: { id } });
        expect(data).toEqual([]);
      }
    }
  );

  it("keeps the saved note when it was only archived", async () => {
    const { ids, save, allowLink, findByText } =
      await openUploadWithRefusedLink(["one.pdf"]);
    await datafn.node.mutate({ operation: "archive", id: ids[0] });

    allowLink();
    await save();
    await findByText("Select file");

    expect(insertNodes).toHaveBeenCalledOnce();
    const { data } = await datafn.node.query({
      filters: { id: ids[0] },
      select: ["id", "links.#"],
      metadata: { includeArchived: true }
    });
    expect(data).toMatchObject([
      { links: [expect.anything(), expect.anything()] }
    ]);
  });

  it.each(
    [
      { names: ["one.pdf", "two.pdf"], failure: "note" },
      { names: ["one.md", "two.md"], failure: "note" },
      { names: ["one.md", "two.pdf"], failure: "note" },
      { names: ["one.pdf", "two.pdf"], failure: "upload" },
      { names: ["one.md", "two.pdf"], failure: "upload" }
    ].flatMap((entry) =>
      ["Go back", "Save all"].map((next) => ({ ...entry, next }))
    )
  )(
    "keeps the details of the stored note in $names when the second $failure fails, followed by $next",
    async ({ names, failure, next }) => {
      const persistence = await vi.importActual<typeof capturePersistence>(
        "@nucleum/features/memory/capture/capture-persistence"
      );
      let isFailing = true;
      const storedIds: string[] = [];
      insertNodes.mockImplementation(async (nodes, params) => {
        const [root] = [nodes].flat();
        if (isFailing && failure === "note" && root.label === names[1]) {
          throw new NoteNotStoredError({ ok: false });
        }
        storedIds.push(root.id);
        return persistence.insertCapturedNodes(nodes, params);
      });
      upload.mockImplementation(async (_type, name) =>
        isFailing && failure === "upload" && name === names[1]
          ? undefined
          : [{ id: "file:fake" }]
      );
      const linkWrites = vi.spyOn(capturePersistence, "persistContentLinks");
      const propertyWrites = vi.spyOn(
        capturePersistence,
        "persistCapturedNodeRelations"
      );
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      const { container, findByRole, findByText, getByText } =
        await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      await enterDetails(container, store);
      await store.directLink({
        id: "node:linked",
        contentType: NodeType.NODULAR_MARKDOWN
      } as INodeThumb);
      await fireEvent.change(
        container.querySelector('input[type="file"][multiple]')!,
        { target: { files: names.map(createFile) } }
      );

      const saveAll = () => findByRole("button", { name: "Save all" });
      await fireEvent.click(await saveAll());
      await waitFor(() => {
        expect(storedIds).toHaveLength(1);
        expect(store.get().isSaving).toBe(false);
      });
      isFailing = false;
      if (next === "Go back") {
        const uploader = getByText("2 files selected").closest(
          ".border-dashed"
        )! as HTMLElement;
        await fireEvent.click(within(uploader).getAllByRole("button")[0]);
        await findByText("Record");
      } else {
        await fireEvent.click(await saveAll());
        await findByText("Select file");
      }

      expect(storedIds).toHaveLength(next === "Go back" ? 1 : 2);
      const relations: string[] = ["links.#", "collections.#", "propertyValues.#"];
      for (const id of storedIds) {
        expect(
          await datafn.node.select(id, { select: relations })
        ).toMatchObject({
          links: [expect.objectContaining({ to: "node:linked" })],
          collections: [expect.objectContaining({ to: "collection:fake" })],
          propertyValues: [expect.objectContaining({ value: "Fake value" })]
        });
        const writtenLinks = linkWrites.mock.calls
          .flatMap(([links]) => links ?? [])
          .filter((link) => link.in === id)
          .map((link) => link.out);
        expect(writtenLinks.sort()).toEqual(["collection:fake", "node:linked"]);
        expect(
          propertyWrites.mock.calls
            .flatMap(([nodes]) => nodes)
            .filter((node) => node.id === id)
        ).toHaveLength(1);
      }
    }
  );

  const typedTitles = ["0", "false", "None"].flatMap((title) =>
    ["one.pdf", "one.md"].map((name) => ({ title, name }))
  );

  it.each(typedTitles)(
    "saves $name with the title $title",
    async ({ title, name }) => {
      const resolveStore = vi.spyOn(ActiveCaptureStore, "resolve");
      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      const { container, findByText } = await openUpload();
      const store = resolveStore.mock.results.at(-1)!
        .value as IActiveCaptureStore;
      const input = container.querySelector<HTMLElement>("#capture-title")!;
      input.textContent = title;
      await fireEvent.keyUp(input, { key: "e" });

      const type = name.endsWith(".md") ? "text/markdown" : "application/pdf";
      const file = Object.assign(new File(["Example"], name, { type }), {
        text: async () => "Example"
      });
      await store.saveFile(file, undefined, {
        uploadDetails: {
          file,
          contentType: name.endsWith(".md")
            ? NodeType.NODULAR_MARKDOWN
            : NodeType.PDF
        }
      });
      await findByText("Select file");

      expect(savedNodes()[0]).toMatchObject({ label: title });
    }
  );

  it.each(typedTitles)(
    "corrects the title of the saved $name to $title",
    async ({ title, name }) => {
      const { container, ids, save, allowLink, findByText } =
        await openUploadWithRefusedLink([name]);
      const input = container.querySelector<HTMLElement>("#capture-title")!;
      input.textContent = title;
      await fireEvent.keyUp(input, { key: "e" });

      allowLink();
      await save();
      await findByText("Select file");

      expect(
        await datafn.node.select(ids[0], { select: ["label"] })
      ).toMatchObject({ label: title });
    }
  );
});
