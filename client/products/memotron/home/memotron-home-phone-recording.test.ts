import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get } from "svelte/store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance
} from "vitest";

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
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { ActionType } from "@nucleum/client/config/action.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
import { configureActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
import RightPanel from "@nucleum/shell/rightPanel/RightPanel.svelte";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { refuseLayerClose } from "@nucleum/shell/navigation/layer-close-refusal";
import { actionRunner } from "@nucleum/surfaces/commands/action-runner";
import { preparePhoneHome } from "./memotron-home-phone.test.setup";
import MemotronHomeOnMobile from "./MemotronHomeOnMobile.svelte";

const captureId = "capture:phone-draft" as IRecordId;
const embed = {
  id: "node:fake-embed" as IRecordId,
  contentType: NodeType.EMBED,
  body: { subType: NodeType.AUDIO }
};

beforeEach(() => {
  preparePhoneHome();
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

describe("Capture that refuses to close", () => {
  const capture = "node_create";
  const other = "fake_tool";
  let toggle: MockInstance<typeof navigation.toggleSearchParam>;
  let close: MockInstance<typeof navigation.closeResource>;

  beforeEach(() => {
    toggle = vi
      .spyOn(navigation, "toggleSearchParam")
      .mockImplementation(() => undefined);
    close = vi
      .spyOn(navigation, "closeResource")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    toggle.mockRestore();
    close.mockRestore();
    window.history.replaceState(null, "", "/");
  });

  const run = (slug: string, accessMode: AccessMode) => () => {
    appStore.update((store) => ({
      ...store,
      actions: [
        { action: slug, label: "Fake", type: ActionType.LIVE, accessMode }
      ]
    }));
    actionRunner.runAction(slug);
  };

  it.each([
    [
      "a second press of its button",
      AccessMode.OVERLAY,
      run(capture, AccessMode.OVERLAY),
      () =>
        expect(toggle).toHaveBeenCalledExactlyOnceWith([AccessMode.OVERLAY])
    ],
    [
      "another tool in its panel",
      AccessMode.PANEL,
      run(other, AccessMode.PANEL),
      () =>
        expect(toggle).toHaveBeenCalledExactlyOnceWith({
          [AccessMode.PANEL]: other
        })
    ],
    [
      "an overlay in place of its page",
      AccessMode.PAGE,
      run(other, AccessMode.OVERLAY),
      () =>
        expect(toggle).toHaveBeenCalledExactlyOnceWith({
          [AccessMode.PAGE]: null,
          [AccessMode.BESIDE_PAGE]: null,
          [AppSearchParam.MAX]: null,
          [AccessMode.OVERLAY]: other
        })
    ],
    [
      "going back from its page",
      AccessMode.PAGE,
      () => expect(navigation.backInTrail()).toBe(true),
      () =>
        expect(close).toHaveBeenCalledExactlyOnceWith({
          accessMode: AccessMode.PAGE,
          isHistoryBack: true
        })
    ]
  ])("stays open on %s", (_way, layer, leave, expectLeft) => {
    window.history.replaceState(null, "", `/?${layer}=${capture}`);
    const release = refuseLayerClose(layer, () => true);

    leave();
    expect(toggle).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    release();
    leave();
    expectLeft();
  });

  it("stays open on the close button of its sheet", async () => {
    configureActionRenderer((() => ({})) as never);
    const view = render(RightPanel, {
      action: { action: capture, label: "Capture" } as never,
      isSheet: true
    });
    const press = () =>
      fireEvent.click(view.getByTestId("right-panel-sheet-close"));
    const release = refuseLayerClose(AccessMode.PANEL, () => true);

    await press();
    expect(toggle).not.toHaveBeenCalled();

    release();
    await press();
    expect(toggle).toHaveBeenCalledExactlyOnceWith([AccessMode.PANEL]);
  });
});
