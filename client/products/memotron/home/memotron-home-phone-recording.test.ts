import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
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
  return {
    openDraft: undefined as undefined | ((draft: unknown) => void)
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
vi.mock(
  "@nucleum/features/memory/capture/typeSelector/TypeSelectorOnMobile.svelte",
  () => ({
    default: (
      _anchor: unknown,
      props: { onDraftSelect: (draft: unknown) => void }
    ) => {
      mocks.openDraft = props.onDraftSelect;
      return {};
    }
  })
);

import {
  insertNodes,
  shownErrors,
  upload
} from "@nucleum/features/memory/capture/capture-refusal.test.setup";
import { NoteNotStoredError } from "@nucleum/features/memory/capture/capture-persistence";
import { ActiveCaptureStore } from "@nucleum/features/memory/capture/capture.store";
import { CaptureMethod } from "@nucleum/features/memory/capture/capture.type";
import account from "@nucleum/client/runtime/account/account.store";
import {
  UserDataMode,
  type UserAccount
} from "@nucleum/client/runtime/account/account.type";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { ActionType } from "@nucleum/client/config/action.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { refuseLayerClose } from "@nucleum/shell/navigation/top-layer";
import { actionRunner } from "@nucleum/surfaces/commands/action-runner";
import MemotronHomeOnMobile from "./MemotronHomeOnMobile.svelte";

const captureId = "capture:phone-draft" as IRecordId;
const embed = {
  id: "node:fake-embed" as IRecordId,
  contentType: NodeType.EMBED,
  body: { subType: NodeType.AUDIO }
};

beforeEach(() => {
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
  confirmationNotification.set(undefined);
});

it.each(["saved", "discarded"])(
  "a draft opened on the phone home offers its kept recording, which can be %s",
  async (end) => {
    const capture = ActiveCaptureStore.resolve(captureId);
    capture.reset();
    const body = { blocks: [embed] };
    capture.update((store) => ({ ...store, body: body as never }));
    await expect(
      capture.saveAudioRecording(new Blob(["fake recording"]), 3, {
        isEmbedContext: true,
        embedBlockId: embed.id
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);

    const view = render(MemotronHomeOnMobile);
    await waitFor(() => expect(mocks.openDraft).toBeDefined());
    mocks.openDraft?.({ id: captureId, body });
    const label = await view.findByText("Save");
    expect(await capture.save()).toBe(false);

    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    if (end === "saved") {
      await fireEvent.click(within(label.parentElement!).getByRole("button"));
    } else {
      const controls = label.parentElement!.parentElement!;
      await fireEvent.click(within(controls).getAllByRole("button")[0]);
      await get(confirmationNotification)?.confirmAction?.callback?.();
    }
    await waitFor(() =>
      expect(capture.get().unsavedEmbedRecordings).toEqual({})
    );
    expect(insertNodes).toHaveBeenCalledTimes(end === "saved" ? 2 : 1);
  }
);

it.each([CaptureMethod.MARKDOWN, CaptureMethod.UPLOAD, CaptureMethod.AUDIO])(
  "keeps the refused recording in front of the user when closing %s on the phone home",
  async (method) => {
    toasts.reset();
    const capture = ActiveCaptureStore.resolve(captureId);
    capture.reset();
    const view = render(MemotronHomeOnMobile);
    await waitFor(() => expect(mocks.openDraft).toBeDefined());
    mocks.openDraft?.({ id: captureId, body: { blocks: [embed] } });

    const recording = new Blob(["fake recording"]);
    await expect(
      capture.saveAudioRecording(recording, 3, {
        isEmbedContext: true,
        embedBlockId: embed.id
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    const captureSave = await view.findByTestId("capture-save-button");
    await capture.onTypeSelect(method);

    if (method === CaptureMethod.UPLOAD) {
      const uploader = await view.findByText("Drag and drop your files here");
      await fireEvent.click(
        within(uploader.closest(".border-dashed")!).getAllByRole("button")[0]
      );
    } else if (method === CaptureMethod.AUDIO) {
      const start = await view.findByText("Start");
      await fireEvent.click(
        within(start.parentElement!.parentElement!).getAllByRole("button")[0]
      );
    } else {
      await fireEvent.click(
        within(captureSave.parentElement!).getAllByRole("button").at(-1)!
      );
    }

    expect(shownErrors()).toContain(
      "The recording in this note is not saved. Save or discard it first."
    );
    const saveRecording = await view.findByText("Save");
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    await fireEvent.click(
      within(saveRecording.parentElement!).getByRole("button")
    );
    await waitFor(() => expect(capture.get().unsavedEmbedRecordings).toEqual({}));
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
    expect(insertNodes).toHaveBeenCalledTimes(2);
    toasts.reset();
  }
);

it("keeps Capture open on a second press of its button while it refuses to close", () => {
  const toggle = vi
    .spyOn(navigation, "toggleSearchParam")
    .mockImplementation(() => undefined);
  const slug = "node_create";
  appStore.update((store) => ({
    ...store,
    actions: [
      {
        action: slug,
        label: "Capture",
        type: ActionType.LIVE,
        accessMode: AccessMode.OVERLAY
      }
    ]
  }));
  window.history.replaceState(null, "", `/?overlay=${slug}`);
  const release = refuseLayerClose(AccessMode.OVERLAY, () => true);

  actionRunner.runAction(slug);
  expect(toggle).not.toHaveBeenCalled();

  release();
  actionRunner.runAction(slug);
  expect(toggle).toHaveBeenCalledExactlyOnceWith([AccessMode.OVERLAY]);
  toggle.mockRestore();
  window.history.replaceState(null, "", "/");
});
