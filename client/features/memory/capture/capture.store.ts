import { parseMetadata } from "./capture-metadata";
import {
  resolveLinkedCollectionId,
  handleSingleNodePostSave,
  closeCaptureAfterSave
} from "./capture-completion";
import { resolveLocation } from "./capture-location";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { fileUpload } from "@nucleum/shared-state/files/file-upload";
import { resolveUrl } from "@nucleum/features/memory/capture/browser-tab-data";
import { get, writable } from "svelte/store";
import { SvelteMap } from "svelte/reactivity";
import { Resource } from "@nucleum/datafn/resource.enum";
import { LinkType } from "@nucleum/datafn/link.type";
import {
  type INodeCapture,
  type IMediaNode,
  type INodeThumb,
  type IMediaGridItem,
  type IWebPage,
  type IImageMetadata,
  type IImageNode,
  headingNodeTypes,
  NodeMetaType,
  type INodeStructure,
  type INode,
  type IClip
} from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import {
  CaptureMethod,
  type IActiveCapture,
  type ICapture,
  type ICaptureFile,
  type ICaptureLink,
  type IPasteCaptureData,
  type IUnsavedRecording
} from "@nucleum/features/memory/capture/capture.type";
import account from "@nucleum/client/runtime/account/account.store";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { PlayActionState } from "@nucleum/shared-state/events/event.enum";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import {
  generateMarkdownText,
  resolveHeadingParent
} from "@nucleum/features/memory/node/node.utils";
import { hierarchyFactorLimit } from "@nucleum/features/memory/node/node.store";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { resolveContentTypeForFile } from "@nucleum/features/memory/capture/capture.utils";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import {
  CollectionType,
  type ICollection,
  type ICollectionItemPropertyValue,
  type ICollectionThumb
} from "@nucleum/features/collections/collection.type";
import {
  determineResourceType,
  isSameResource,
  resourceAction,
  resourceInList
} from "@nucleum/datafn/resource.utils";
import { resolveResource } from "@nucleum/datafn/resource-query.utils";
import type { IFile } from "@nucleum/shared-state/files/file.type";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
import {
  UIState,
  UIStateScope
} from "@nucleum/shared-state/preferences/ui-state/uiState.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import view from "@21n/ui/environment/view.store";
import context from "@nucleum/client/runtime/context.store";
import { OperatingSystem } from "@nucleum/client/runtime/context.type";
import { isValidArrayWithData } from "@21n/shared-utils/obj.utils";
import {
  fetchYouTubeMetadata,
  resolveUrlData,
  resolveWebpageLabel
} from "@nucleum/features/memory/node/url.utils";
import { getDeviceInfo } from "@21n/shared-utils/browser-platform";
import {
  extractRootStructure,
  extractStructureForChildren,
  headingTextFromHtml,
  isEmptyMd,
  resolveDefaultBodyForBlock,
  textToMdBlocks
} from "@nucleum/features/memory/markdown/markdown.utils";
import type { IBlock } from "@nucleum/features/memory/markdown/md.type";
import { escapeHtmlKeepingEntities } from "@21n/ui/elements/markdown/markdown.utils";
import { ActiveResourceStore } from "@nucleum/shared-state/resources/active-resource.store";
import type { CaptureSaveSource } from "@nucleum/features/memory/capture/capture-instances";
import { convertWebMToWav } from "@nucleum/client/runtime/audio/audio.utils";
import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
import { resolveCalendarNotesId } from "@nucleum/features/calendar/calendar.utils";
import { getUtcSafeDay } from "@21n/ui/elements/datetime/datetime.utils";
import type { IMarkdownTemplate } from "@nucleum/features/memory/markdown/md.type";
import { isValidString } from "@21n/shared-utils/text.utils";
import { isRecordId } from "@nucleum/datafn/resource.utils";
import { debouncer } from "@21n/shared-utils/debounce";
import { openPasteConfirmationModalFromClipboard } from "@nucleum/features/memory/capture/paste.utils";
import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import {
  resolveClipboardBlockType,
  isMediaGridBlock
} from "@nucleum/features/memory/capture/clipboard-content";
import { getMdStore } from "@nucleum/features/memory/markdown/markdown.store";
import {
  insertCapturedNodes,
  removeCapturedNode,
  NoteNotStoredError,
  persistCapturedNodeRelations,
  persistContentLinks,
  removeContentLink
} from "@nucleum/features/memory/capture/capture-persistence";

export const currentUserId: string = get(account)?.userInfo?.id ?? "";

const captureAction = resourceAction(Resource.node, ResourceActionType.CREATE);
const holdToastId = "capture-unsaved-embed-recording";

type PhoneUploadFile = ICaptureFile & {
  savedNode?: { id: IRecordId; label?: string | null };
  /** The last accepted write for each detail, kept with the selected file. Links also know how to take themselves back. */
  savedUploadRelations?: Map<
    string,
    { payload: string; takeBack?: () => Promise<unknown> }
  >;
};

export const clipboard = writable<IPasteCaptureData | null>(null);

function generateSeedStore(): IActiveCapture {
  const blockId = generateResourceId(Resource.node);
  const nodeId = generateResourceId(Resource.node);
  return {
    id: generateResourceId(Resource.capture),
    accessMode: AccessMode.OVERLAY,
    createdAt: new Date(),
    updatedAt: new Date(),
    createdBy: currentUserId,
    updatedBy: currentUserId,
    method: CaptureMethod.MARKDOWN,
    nodeId,
    refreshId: new Date().getTime(),
    label: "",
    propertyValues: [],
    links: [],
    avatar: null,
    childrenWithStructure: [],
    rootStructure: [],
    body: {
      blocks: [
        {
          contentType: NodeType.SIMPLE_TEXT,
          body: "",
          id: blockId
        }
      ]
    }
  };
}

export type IActiveCaptureStore = InstanceType<typeof ActiveCaptureStore>;

/** The title entered for a file, or the file's name when none was entered. */
function resolveFileTitle(label: string | null | undefined, file: File) {
  return label?.trim() ? label : file.name;
}

/** The capture store of an embed: the one of the note it is in, or of the Capture it is written in. */
export function resolveEmbedCaptureStore(
  nodeId: IRecordId | undefined,
  captureId: IRecordId | undefined
): IActiveCaptureStore | undefined {
  const id = nodeId ? nodeId + "capture" : captureId;
  return id ? ActiveCaptureStore.resolve(id as IRecordId) : undefined;
}

/** Throws when DataFn resolves a draft write as refused, keeping its reported errors as the cause. */
function assertDraftWritten(result: unknown) {
  if (!result) return;
  try {
    assertDatafnMutationSucceeded(result);
  } catch {
    throw new Error("Capture draft write failed", { cause: result });
  }
}

/** The title as its editor writes it back, with every web link as https and HTML escaped. */
const resolveEditorLabel = (label: string) =>
  escapeHtmlKeepingEntities(label.replaceAll("](http://", "](https://"));

/**
 * Puts a stored recording into the embed block of the view it was made in.
 * Returns false when that block is gone or holds something else by now.
 */
export type FillEmbed = (
  node: Pick<INode, "id" | "contentType">,
  embeddedId: IRecordId | undefined
) => boolean;

export class ActiveCaptureStore extends ActiveResourceStore<
  ICapture,
  IActiveCapture
> {
  /** Whether the user already knows that the draft content is not being saved. */
  private isContentFailureShown = false;

  /** Changes when the draft is saved, reset or loaded again, so a late write can tell that it belongs to an earlier draft. */
  private draftVersion = 0;

  /** The latest recording being saved for each embed block. A reopened embed follows it. */
  private savingEmbedRecordings = new SvelteMap<IRecordId, IUnsavedRecording>();

  /** The state of each embed recorder whose recording is not stored or kept yet. */
  private embedRecorders = new Map<symbol, PlayActionState>();

  /** The latest view of each embed block and what it refers to. A saved note has its blocks only there. */
  private shownEmbeds = new Map<
    IRecordId,
    { view: object; embeddedId: IRecordId | undefined }
  >();

  /** Recordings not stored whose embed block already keeps another one. The next is offered once that is dealt with. */
  private queuedEmbedRecordings = new Map<IRecordId, IUnsavedRecording[]>();

  /** Recordings given up while they were being saved. */
  private discardedRecordings = new WeakSet<Blob>();

  /** Whether {@link holdForUnsavedEmbedRecording} showed a message that still applies. */
  private isHoldShown = false;

  /** The last draft version saved as a note, whose late writes are dropped, the version its title was last edited in, and that title. */
  private savedVersion = -1;
  private labelVersion = 0;
  private lastLabel = "";

  constructor(capture: IRecordId) {
    super(capture);
    this.set({ ...generateSeedStore(), id: capture });
  }

  async modify(
    val: Partial<ICapture>,
    params?: { isPreventBackPropagation?: boolean }
  ) {
    const shouldUpdateActive = !params?.isPreventBackPropagation;
    const previous = shouldUpdateActive ? this.get() : undefined;
    if (shouldUpdateActive) {
      this.update((prev) => ({ ...prev, ...val }));
    }
    try {
      await this.mergeDraft(val);
    } catch (error) {
      if (previous) this.set(previous);
      throw error;
    }
  }

  private mergeDraft(val: Partial<ICapture>) {
    return datafn.capture.mutate({
      operation: "merge",
      id: this.id.toString(),
      record: {
        id: this.id,
        ...val
      }
    });
  }

  async delete() {
    return this.deletePermanently();
  }

  async deletePermanently() {
    const result = await datafn.capture.mutate({
      operation: "delete",
      id: this.id.toString()
    });
    assertDraftWritten(result);
  }

  /** Turns pending writes into writes of an earlier draft and lets the next failed save show its error. */
  private startDraftVersion() {
    this.draftVersion += 1;
    this.isContentFailureShown = false;
  }

  /** Logs the cause as its own field, since the debug sink drops it from errors. */
  private logDraftFailure(at: string, error: unknown) {
    if (isAccountMismatch(error)) return;
    const cause = error instanceof Error ? error.cause : undefined;
    logger.error({
      at: `CaptureStore.${at}`,
      captureId: this.id,
      error,
      cause
    });
  }

  /**
   * Shows changed links and saves them on the draft, reporting a failure
   * instead of rejecting. The links stay in the store after a failure, so they
   * are still saved with the note. Failures of one paste share one toast. A
   * write that fails after the draft was saved, reset or loaded again is only logged.
   */
  private async saveDraftLinks(links: ICaptureLink[]) {
    const version = this.draftVersion;
    this.update((store) => ({ ...store, links }));
    try {
      assertDraftWritten(await this.mergeDraft({ links }));
    } catch (error) {
      this.logDraftFailure("saveDraftLinks", error);
      if (version !== this.draftVersion) return;
      toasts.trigger({
        id: "capture-links-failure",
        message: "Links on this draft were not saved.",
        type: AlertType.ERROR
      });
    }
  }

  async init(params?: {
    isWindowDnD?: boolean;
    method?: CaptureMethod;
    linkQueryParam?: string | null;
    bulkQueryParam?: string | null;
    clipBoardQueryParam?: string | null;
  }) {
    this.update((store) => {
      return {
        ...store,
        ...params
      };
    });
    if (params?.linkQueryParam) {
      await this.setTypeFromLinkParam(params.linkQueryParam);
    } else {
      this.refreshEmptyState();
    }
    if (params?.clipBoardQueryParam === "true") {
      await this.onClipboard();
    }
  }

  /**
   * Handles clipboard event - insert into markdown option via global paste or file uploader
   */
  async onClipboard() {
    try {
      const data = get(clipboard);
      logger.debug({
        at: "Capture.svelte - onClipboard",
        data
      });
      const val = this.get();
      const ogEmptyState = val.isEmpty;
      this.update((store) => ({
        ...store,
        isEmpty: false,
        isProcessingClipboard: true
      }));
      if (!data) return;
      let newBlock: IBlock[] | undefined = undefined;
      if (data.multipleFiles) {
        const result = await this.saveMultipleFiles(data.multipleFiles.files, {
          isEmbedContext: true
        });
        if (!result || "error" in result) return;
        result.forEach((x) => {
          const block: IBlock = {
            id: generateResourceId(Resource.node),
            contentType: NodeType.EMBED,
            body: {
              id: x.id,
              subType: x.contentType
            }
          };
          newBlock = [...(newBlock ?? []), block];
          void this.addMentionLink("root", x as INodeThumb, {
            location: block.id
          });
        });
      } else if (data.file) {
        const result = await this.saveFile(data.file, data.contentType, {
          isEmbedContext: true
        });
        if (!result || "error" in result) return;
        newBlock = [
          {
            id: generateResourceId(Resource.node),
            contentType: NodeType.EMBED,
            body: {
              id: result.id,
              subType: result.contentType
            }
          }
        ];
        void this.addMentionLink("root", result as INodeThumb, {
          location: newBlock[0].id
        });
      } else if (data.text) {
        if (data.textMetadata?.isMultiBlockText) {
          newBlock = textToMdBlocks(data.text);
        } else if (data.textMetadata?.isUrl) {
          const saveResult = await this.saveWebpage(data.text, {
            contentType: data.contentType,
            isEmbedContext: true
          });
          if (
            !saveResult ||
            !Array.isArray(saveResult) ||
            "error" in saveResult
          )
            return;
          newBlock = [
            {
              id: generateResourceId(Resource.node),
              contentType: NodeType.EMBED,
              body: {
                id: saveResult[0].id,
                subType: saveResult[0].contentType
              }
            }
          ];
          void this.addMentionLink("root", saveResult[0] as INodeThumb, {
            location: newBlock[0].id
          });
        } else {
          const contentType = resolveClipboardBlockType(data.contentType);
          newBlock = [
            {
              id: generateResourceId(Resource.node),
              contentType,
              body: resolveDefaultBodyForBlock(contentType, data.text)
            } as IBlock
          ];
        }
      }

      if (!newBlock) return;
      if (val.body) {
        if (ogEmptyState) {
          val.body.blocks.unshift(...newBlock);
        } else {
          val.body.blocks.push(...newBlock);
        }
      }
      this.update((store) => ({
        ...store,
        body: val.body,
        refreshId: new Date().getTime()
      }));
      void this.persistContent();
    } catch (e) {
      if (!isAccountMismatch(e)) {
        logger.error({ at: "Capture.svelte - onClipboard", error: e });
      }
      if (e instanceof NoteNotStoredError) {
        toasts.error("Failed to paste. Please try again.");
      }
    } finally {
      this.update((store) => ({
        ...store,
        isEmpty: false,
        isProcessingClipboard: false
      }));
      clipboard.set(null);
    }
  }

  /**
   * Shows a stored draft. It starts a new draft version, so its first failed
   * save is shown even when an earlier failure was. A recording that was not
   * saved yet is shown again, so it can still be saved, also when the stored
   * draft is older than the embed it was made in or has its block as text.
   * A pending file note reopens in Upload when there is no body content or recording to recover.
   */
  load(draft: ICapture) {
    this.startDraftVersion();
    const loaded = { ...this.get(), ...draft };
    const body = this.offerTurnedEmbedRecordings(
      this.keepHeldEmbedBlocks(loaded.body)
    );
    const blocks = body && "blocks" in body ? body.blocks : [];
    const block = blocks?.length === 1 ? blocks[0] : undefined;
    const headingText = block?.label ?? block?.body ?? "";
    const emptyText = block && block.contentType === NodeType.SIMPLE_TEXT && block.body === "";
    const emptyHeading = block && headingNodeTypes.includes(block.contentType) &&
      typeof headingText === "string" && !headingTextFromHtml(headingText).trim();
    const offerFiles = (blocks?.length === 0 || emptyText || emptyHeading) &&
      loaded.selectedFiles?.files.some((file) => !file.savedNode) &&
      !this.resolveEmbedRecordingHold();
    this.update((store) => {
      return {
        ...store,
        ...draft,
        body,
        ...(offerFiles && { method: CaptureMethod.UPLOAD }),
        ...(store.unsavedRecording && { method: CaptureMethod.AUDIO }),
        isEmpty: false,
        isAvoidSaveLeaks: false,
        refreshId: new Date().getTime()
      };
    });
    this.lastLabel = resolveEditorLabel(this.get().label ?? "");
  }

  reset() {
    logger.log({ at: "CaptureStore.reset" });
    const seedStore = generateSeedStore();
    this.queuedEmbedRecordings.clear();
    this.startDraftVersion();
    this.lastLabel = "";
    this.update(() => {
      return {
        ...seedStore,
        isEmpty: true,
        method: CaptureMethod.MARKDOWN,
        refreshId: new Date().getTime()
      };
    });
  }

  async onTypeSelect(val: CaptureMethod | IRecordId) {
    logger.debug({ context: "onTypeSelect", val });
    if (!val) return;
    if (val === CaptureMethod.PASTE) {
      await openPasteConfirmationModalFromClipboard();
      navigation.closeResource({ accessMode: AccessMode.OVERLAY });
      return;
    }
    const isCollection = isRecordId(val, Resource.collection);
    if (!isCollection) {
      this.update((store) => {
        return {
          ...store,
          method: val as CaptureMethod,
          isEmpty: false
        };
      });
      return;
    }
    const typeResult = await datafn.collection.query({
      filters: { id: val },
      limit: 1,
      metadata: {
        includeTrashed: true,
        includeArchived: true
      }
    });
    const type = typeResult.data[0] as ICollection | undefined;
    if (!type) return;
    const link: ICaptureLink = {
      from: "root",
      to: type.id,
      linkType: LinkType.DIRECT,
      toType: Resource.collection,
      toSubType: CollectionType.TYPED
    };

    this.update((store) => {
      return {
        ...store,
        isLinksExpanded: true,
        isEmpty: false,
        expandedType: val
      };
    });
    const store = this.get();
    void this.saveDraftLinks([...(store.links ?? []), link]);
  }

  refreshEmptyState(e?: CustomEvent) {
    logger.log({
      at: "Capture.svelte - refreshEmptyState",
      e
    });
    const val = this.get();
    const isNonEmptyMd =
      val.body &&
      "blocks" in val.body &&
      !isEmptyMd(e?.detail?.md?.blocks ?? val.body.blocks);
    const isNonEmptyLabel = isValidString(val.label);
    const hasLinks = val.links && val.links.length > 0;
    if (
      val.isWindowDnD ||
      isNonEmptyLabel ||
      isNonEmptyMd ||
      val.method === CaptureMethod.AUDIO ||
      hasLinks
    ) {
      this.update((store) => {
        return {
          ...store,
          isEmpty: false
        };
      });
    } else {
      this.update((store) => {
        return {
          ...store,
          isEmpty: true
        };
      });
    }
  }

  private setIsSaving(val: boolean) {
    this.update((store) => {
      return {
        ...store,
        isSaving: val
      };
    });
  }

  private async setTypeFromLinkParam(linkQueryParam: string) {
    await this.directLink(linkQueryParam);
    this.update((store) => {
      return {
        ...store,
        isLinksExpanded: true,
        isCaptureFromCollectionPage: true
      };
    });
  }

  /**
   * Notes: isAvoidSaveLeaks is used to prevent save after delete action of capture. This is happening when using shortcut to save which is in turn triggering keyboard events -> onContentChange -> persist or persistLabel.
   *
   * A failed save is logged and never rejects. Typing saves again and again, so the error shows once until a save succeeds. A save that fails after the draft was saved, reset or loaded again is only logged, also when it was scheduled before that. So is one with `isErrorShown`, when the user was just told that the note was not saved.
   */
  async persistContent(version = this.draftVersion, isErrorShown = false) {
    const val = this.get();
    if (val.isSaving || val.isAvoidSaveLeaks) return;
    if (version <= this.savedVersion) return;
    try {
      assertDraftWritten(
        await this.mergeDraft({
          body: val.body,
          childrenWithStructure: val.childrenWithStructure,
          rootStructure: val.rootStructure
        })
      );
      if (version === this.draftVersion) this.isContentFailureShown = false;
    } catch (error) {
      this.logDraftFailure("persistContent", error);
      if (version !== this.draftVersion || this.isContentFailureShown) return;
      if (isErrorShown) return;
      this.isContentFailureShown = true;
      toasts.error("Draft not saved. Keep this open and try again.");
    }
  }

  /** Notes a title edit, which {@link isLabelOfSavedNote} tells from one of an earlier draft. The title also reports key presses and links it shows, which change no text. */
  onLabelChanges() {
    const label = resolveEditorLabel(this.get().label ?? "");
    if (label !== this.lastLabel) this.labelVersion = this.draftVersion;
    this.lastLabel = label;
    this.refreshEmptyState();
  }

  /** Whether the title was last edited before the draft was saved as a note. */
  isLabelOfSavedNote() {
    return this.labelVersion <= this.savedVersion;
  }

  private debouncedPersistContent = debouncer(this.persistContent, 1000);

  /**
   * Note: Timeout is added to refreshEmptyState as the the captureStore.body is not populated immediately in case of pasting something into capture.
   * @param e
   */
  onMdContentChanges(e: CustomEvent) {
    const val = this.get();
    if (val.isSaving) return;
    logger.log({
      at: "CaptureStore.onMdContentChanges",
      captureId: val.id,
      blockCount:
        val.body && "blocks" in val.body ? val.body.blocks.length : undefined,
      rootStructureLength: val.rootStructure.length,
      childrenWithStructureLength: val.childrenWithStructure.length,
      detailRootLength: Array.isArray(e.detail?.root)
        ? e.detail.root.length
        : 0,
      detailChildrenWithStructureLength: Array.isArray(
        e.detail?.childrenWithStructure
      )
        ? e.detail.childrenWithStructure.length
        : 0
    });
    this.debouncedPersistContent(this.draftVersion);
    setTimeout(() => {
      this.refreshEmptyState();
      this.dismissEndedHold();
    }, 100);
  }

  /**
   * Shows that the note was not stored and logs unexpected causes.
   * Returns false for errors unrelated to storing the note.
   */
  reportNoteNotStored(
    error: unknown,
    message = "Note not saved. Keep this open and try again."
  ) {
    if (!(error instanceof NoteNotStoredError)) return false;
    this.logDraftFailure("save", error);
    toasts.error(message);
    return true;
  }

  /**
   * Whether the capture view in use saves its own recording, photo or files.
   * Saving the empty text instead would close Capture and lose them.
   */
  private hasOwnSave() {
    return [
      CaptureMethod.AUDIO,
      CaptureMethod.CAMERA,
      CaptureMethod.UPLOAD
    ].some((method) => method === this.get().method);
  }

  /** Keeps the recording of an embed block, or drops it when none is given. */
  private keepEmbedRecording(
    blockId: IRecordId,
    recording?: IUnsavedRecording
  ) {
    this.update((prev) => {
      const { [blockId]: _previous, ...others } =
        prev.unsavedEmbedRecordings ?? {};
      return {
        ...prev,
        unsavedEmbedRecordings: recording
          ? { ...others, [blockId]: recording }
          : others
      };
    });
  }

  /** Takes the message of {@link holdForUnsavedEmbedRecording} away once nothing holds the note. */
  private dismissEndedHold() {
    if (!this.isHoldShown || this.resolveEmbedRecordingHold()) return;
    this.isHoldShown = false;
    toasts.dismiss(holdToastId);
  }

  /**
   * Drops a recording of an embed block, kept or being saved, when the user
   * gives it up. Without `data`, the one the block offers. Other recordings of
   * the block stay.
   */
  discardEmbedRecording(
    blockId: IRecordId,
    data = this.resolveEmbedRecording(blockId)?.data
  ) {
    if (data) this.discardedRecordings.add(data);
    if (this.isSavingEmbedRecording(blockId, data)) {
      this.savingEmbedRecordings.delete(blockId);
    }
    this.dropKeptRecording(blockId, data);
    this.offerQueuedRecording(blockId);
    this.dismissEndedHold();
  }

  private dropKeptRecording(blockId: IRecordId, data?: Blob) {
    const kept = this.get().unsavedEmbedRecordings?.[blockId];
    if (!kept || kept.data === data) this.keepEmbedRecording(blockId);
  }

  /** Offers the next recording of an embed block that keeps and saves none. */
  private offerQueuedRecording(blockId: IRecordId) {
    if (this.resolveEmbedRecording(blockId)) return;
    const next = this.queuedEmbedRecordings.get(blockId)?.shift();
    if (next) this.keepEmbedRecording(blockId, next);
  }

  /**
   * Holds the note while an embed is recording, since a save removes the
   * recorder and with it the recording. `state` is running, paused, or stopped
   * for a finished recording. Returns the function that ends the hold. A
   * recorder that changes state ends one hold and starts the next at once, so
   * the message goes only when nothing holds the note after that.
   */
  holdForEmbedRecorder(state: PlayActionState) {
    const recorder = Symbol();
    this.embedRecorders.set(recorder, state);
    return () => {
      this.embedRecorders.delete(recorder);
      queueMicrotask(() => this.dismissEndedHold());
    };
  }

  /**
   * Puts a stored recording into the embed block it was made in. It never
   * takes the place of something else. A block that is not in its editor any
   * more is filled in the draft of a Capture. Otherwise the recording stays an
   * audio note of its own.
   */
  private fillEmbed(
    blockId: IRecordId,
    node: Parameters<FillEmbed>[0],
    recording: IUnsavedRecording,
    fill?: FillEmbed
  ) {
    if (this.isEmbedReplaced(blockId, recording)) return;
    if (!fill?.(node, recording.embeddedId)) {
      this.fillDraftEmbed(blockId, node);
    }
  }

  /** Fills an empty audio embed of the draft, also in the editor when it shows the block. */
  private fillDraftEmbed(
    blockId: IRecordId,
    node: Parameters<FillEmbed>[0]
  ) {
    const { body } = this.get();
    if (!body || !("blocks" in body)) return;
    const filled = { id: node.id, subType: node.contentType };
    const fillIn = (blocks: IBlock[]) =>
      blocks.map((block) =>
        block.id === blockId &&
        block.contentType === NodeType.EMBED &&
        block.body?.subType === NodeType.AUDIO &&
        !block.body.id
          ? { ...block, body: { ...block.body, ...filled } }
          : block
      );
    const blocks = fillIn(body.blocks);
    if (!blocks.some((block, at) => block !== body.blocks[at])) return;
    this.update((store) => ({ ...store, body: { ...body, blocks } }));
    getMdStore(this.id.toString()).update((store) => ({
      ...store,
      blocks: fillIn(store.blocks)
    }));
    void this.addMentionLink("root", node as INodeThumb, { location: blockId });
    this.debouncedPersistContent(this.draftVersion);
  }

  /** Whether the user gave up this recording while it was being saved. */
  isDiscardedRecording(data: Blob) {
    return this.discardedRecordings.has(data);
  }

  /**
   * Whether a recording of an embed block is being saved, also when the save
   * started in an earlier view of the block. With `data`, only that recording.
   */
  isSavingEmbedRecording(blockId: IRecordId, data?: Blob) {
    const saving = this.resolveSavingEmbedRecording(blockId);
    return Boolean(saving && (!data || saving.data === data));
  }

  /** The recording of an embed block that is being saved. */
  resolveSavingEmbedRecording(blockId: IRecordId) {
    return this.savingEmbedRecordings.get(blockId);
  }

  /** Tells the store what an embed block refers to in `view`, which is on screen. */
  showEmbed(blockId: IRecordId, view: object, embeddedId?: IRecordId) {
    this.shownEmbeds.set(blockId, { view, embeddedId: embeddedId || undefined });
  }

  /** Whether an embed block was not shown anywhere else after `view`. */
  isLatestEmbedView(blockId: IRecordId, view: object) {
    return this.shownEmbeds.get(blockId)?.view === view;
  }

  /** The resource an embed block of the note refers to, also when it no longer resolves. */
  resolveEmbeddedId(blockId: IRecordId): IRecordId | undefined {
    const { body } = this.get();
    const block =
      body && "blocks" in body
        ? body.blocks.find((block) => block.id === blockId)
        : undefined;
    if (!block) return this.shownEmbeds.get(blockId)?.embeddedId;
    if (block.contentType !== NodeType.EMBED) return undefined;
    return block.body?.id || undefined;
  }

  /**
   * Why the note cannot be saved yet because of a recording in it, as the
   * message for the user. Undefined when no recording holds the note.
   */
  private resolveEmbedRecordingHold() {
    const states = [...this.embedRecorders.values()];
    if (states.includes(PlayActionState.RUNNING)) {
      return "A recording in this note is still running. Finish it first.";
    }
    if (states.includes(PlayActionState.PAUSED)) {
      return "A recording in this note is paused. Finish it first.";
    }
    if (states.length > 0 || this.resolveHeldEmbedBlocks().length > 0) {
      return "The recording in this note is not saved. Save or discard it first.";
    }
    return undefined;
  }

  /** The recording of a block that is being saved or was kept. */
  private resolveEmbedRecording(blockId: IRecordId) {
    return (
      this.savingEmbedRecordings.get(blockId) ??
      this.get().unsavedEmbedRecordings?.[blockId]
    );
  }

  /** Whether a block is no audio embed any more, so it cannot offer the recording made in it. */
  private isTurnedFromAudio(block: IBlock) {
    return (
      block.contentType !== NodeType.EMBED ||
      block.body?.subType !== NodeType.AUDIO
    );
  }

  /**
   * Whether an embed block now refers to something else than when `recording`
   * was made in it. The recording then never fills the block.
   */
  private isEmbedReplaced(blockId: IRecordId, recording: IUnsavedRecording) {
    const id = this.resolveEmbeddedId(blockId);
    return Boolean(id) && id !== (recording.embeddedId || undefined);
  }

  /**
   * The blocks of the note with a finished recording that is not stored yet.
   * One whose embed was deleted does not count. An embed filled with other
   * audio does: it offers the earlier recording below that audio. So does a
   * block turned into another type, since the user did not give up the
   * recording with that.
   */
  private resolveHeldEmbedBlocks() {
    const { body } = this.get();
    if (!body || !("blocks" in body)) return [];
    return body.blocks.filter((block) => this.resolveEmbedRecording(block.id));
  }

  /**
   * The body of a loaded draft, with the blocks that hold a recording now. The
   * stored draft can be older than such a block, when its last write was
   * refused. A block the user deleted holds none, so it does not come back.
   */
  private keepHeldEmbedBlocks(body: IActiveCapture["body"]) {
    const held = this.resolveHeldEmbedBlocks();
    const { body: current } = this.get();
    if (held.length === 0 || !current || !("blocks" in current)) return body;
    const blocks = body && "blocks" in body ? [...body.blocks] : [];
    for (const block of held) {
      const loaded = blocks.find(({ id }) => id === block.id);
      if (!loaded) {
        const index = current.blocks.indexOf(block);
        const previous = current.blocks.slice(0, index).map(({ id }) => id);
        const after = blocks.reduce(
          (last, { id }, at) => (previous.includes(id) ? at : last),
          -1
        );
        blocks.splice(after + 1, 0, block);
      }
    }
    return { ...body, blocks };
  }

  /** Moves the recording of an embed block, kept or being saved, to an empty embed block. */
  private moveEmbedRecording(from: IRecordId, to: IRecordId) {
    const saving = this.savingEmbedRecordings.get(from);
    if (saving) {
      saving.embeddedId = undefined;
      this.savingEmbedRecordings.delete(from);
      this.savingEmbedRecordings.set(to, saving);
    }
    const kept = this.get().unsavedEmbedRecordings?.[from];
    if (kept) {
      this.keepEmbedRecording(from);
      this.keepEmbedRecording(to, { ...kept, embeddedId: undefined });
    }
    const queued = this.queuedEmbedRecordings.get(from);
    if (queued) {
      this.queuedEmbedRecordings.delete(from);
      this.queuedEmbedRecordings.set(to, queued);
    }
  }

  /**
   * The body with an audio embed of its own for each recording whose block is
   * no audio embed any more, below that block. The recording moves there, so it
   * can be saved or discarded. The editor has to be shown anew after it.
   */
  private offerTurnedEmbedRecordings(body: IActiveCapture["body"]) {
    if (!body || !("blocks" in body)) return body;
    const blocks = body.blocks.flatMap((block): IBlock[] => {
      if (
        !this.resolveEmbedRecording(block.id) ||
        !this.isTurnedFromAudio(block)
      ) {
        return [block];
      }
      const id = generateResourceId(Resource.node);
      this.moveEmbedRecording(block.id, id);
      const embed: IBlock = {
        id,
        contentType: NodeType.EMBED,
        body: { subType: NodeType.AUDIO }
      };
      return [block, embed];
    });
    return blocks.length === body.blocks.length ? body : { ...body, blocks };
  }

  /**
   * Shows the recordings of turned blocks in embeds of their own. Waits while
   * another embed records or saves, since the editor is shown anew.
   */
  private showTurnedEmbedRecordings() {
    if (this.embedRecorders.size > 0 || this.savingEmbedRecordings.size > 0) {
      return;
    }
    const { body: current } = this.get();
    const body = this.offerTurnedEmbedRecordings(current);
    if (body === current) return;
    this.update((store) => ({
      ...store,
      body,
      refreshId: new Date().getTime()
    }));
  }

  /** Keeps the note open and shows how to finish, save or discard its recording. */
  holdForUnsavedEmbedRecording() {
    const message = this.resolveEmbedRecordingHold();
    if (!message) return false;

    if (this.get().method !== CaptureMethod.MARKDOWN) {
      this.update((store) => ({ ...store, method: CaptureMethod.MARKDOWN }));
    }
    this.showTurnedEmbedRecordings();
    this.isHoldShown = true;
    toasts.dismiss(holdToastId);
    toasts.trigger({ id: holdToastId, message, type: AlertType.ERROR });
    return true;
  }

  /**
   * Saves the markdown capture. `source` is the Capture that saves it, the
   * only surface the save closes. Returns false when the store did not take the
   * note, when a recording, photo or file is being captured, or when the note
   * holds a recording that is not stored: Capture then keeps its content and
   * the draft, and the caller must not reset it.
   */
  async save(params?: { source?: CaptureSaveSource }) {
    if (this.hasOwnSave()) return false;
    if (this.holdForUnsavedEmbedRecording()) return false;
    this.setIsSaving(true);
    try {
      await this.saveMarkdownCapture(params);
    } catch (error) {
      if (!this.reportNoteNotStored(error)) throw error;
      this.setIsSaving(false);
      void this.persistContent(this.draftVersion, true);
      return false;
    }
    const val = this.get();
    if (val.bulkQueryParam === "true" && val.linkQueryParam) {
      await this.setTypeFromLinkParam(val.linkQueryParam);
    } else {
      this.update((store) => {
        return {
          ...store,
          isEmpty: true
        };
      });
    }
    this.setIsSaving(false);
    return true;
  }

  /**
   * Saves the picked file. Returns false when the store did not take its note;
   * a refused photo returns to the text, since the camera input has closed.
   */
  async handleCapture(event: Event, params?: { source?: CaptureSaveSource }) {
    logger.log({ at: "Capture.svelte - handleCapture", event });
    try {
      this.setIsSaving(true);
      const input = event.target as HTMLInputElement;
      if (input.files && input.files[0]) {
        const file = input.files[0];
        if (file) {
          await this.saveFile(file, undefined, { source: params?.source });
          this.setIsSaving(false);
          return true;
        }
      } else {
        logger.log({
          at: "Capture.svelte - handleCapture - no file present"
        });
      }
    } catch (e) {
      this.setIsSaving(false);
      const message = "File not saved. Please add it again.";
      if (this.reportNoteNotStored(e, message)) {
        if (this.get().method === CaptureMethod.CAMERA) {
          this.update((prev) => ({ ...prev, method: CaptureMethod.MARKDOWN }));
        }
        return false;
      }
      logger.error({ at: "Capture.svelte - handleCapture", error: e });
    }
    return true;
  }

  addMentionLink(
    from: IRecordId,
    to: INodeThumb | ICollectionThumb,
    params?: {
      location?: IRecordId;
      linkTags?: IRecordId[];
    }
  ) {
    return this._addLink(from, to, LinkType.MENTION, params);
  }

  removeMentionLink(from: IRecordId, to: IRecordId) {
    const store = this.get();
    if (!store.links) return;
    if (
      !store.links.some(
        (link) => isSameResource(link.from, from) && isSameResource(link.to, to)
      )
    )
      return;
    const modifiedLinks = store.links.filter(
      (link) =>
        !(isSameResource(link.from, from) && isSameResource(link.to, to))
    );
    void this.saveDraftLinks(modifiedLinks);
  }

  async directLink(item: IRecordId | INodeThumb | ICollectionThumb) {
    if (typeof item === "string" || "tb" in item) {
      const resource = await resolveResource(item as IRecordId);
      if (!resource) return;
      return this._addLink(
        "root",
        resource as INodeThumb | ICollectionThumb,
        LinkType.DIRECT
      );
    } else if (typeof item !== "string") {
      return this._addLink("root", item, LinkType.DIRECT);
    }
  }

  private _addLink(
    from: IRecordId | "root",
    to: INodeThumb | ICollectionThumb,
    linkType: LinkType,
    params?: {
      location?: IRecordId;
      linkTags?: IRecordId[];
    }
  ) {
    const store = this.get();
    if (store.links?.some((link) => isSameResource(link.to, to.id))) return;
    const toType = determineResourceType(to.id);
    const link = {
      from,
      to: to.id,
      linkType,
      toType: toType as typeof Resource.node | typeof Resource.collection,
      toSubType: ("contentType" in to ? to.contentType : to.type) as
        NodeType | CollectionType,
      location: params?.location,
      tags: params?.linkTags
    };
    const links = [...(store.links ?? []), link];
    this.update((current) => ({
      ...current,
      isLinksExpanded: true,
      isEmpty: false
    }));
    return this.saveDraftLinks(links);
  }

  removeDLink(id: IRecordId) {
    const store = this.get();
    if (!store.links) return;
    if (!store.links.some((link) => isSameResource(link.to, id))) return;
    const modifiedLinks = store.links.filter(
      (link) => !isSameResource(link.to, id)
    );
    void this.saveDraftLinks(modifiedLinks);
  }

  async saveFile(
    file: File,
    contentType?: NodeType,
    params?: {
      isOpenOnSave?: boolean;
      isEmbedContext?: boolean;
      creationContext?: IRecordId;
      source?: CaptureSaveSource;
      isErrorToastSuppressed?: boolean;
      uploadDetails?: PhoneUploadFile;
    }
  ) {
    contentType = contentType ?? resolveContentTypeForFile(file);
    if (!contentType) return { error: "File type not supported" };
    if (!params?.isEmbedContext) this.setIsSaving(true);
    try {
      const uploadDetails = params?.uploadDetails;
      if (uploadDetails) await this.forgetMissingNotes([uploadDetails]);
      if (uploadDetails?.savedNode) {
        return await this.finishSingleUpload(uploadDetails, params);
      }
      if (
        contentType === NodeType.NODULAR_MARKDOWN &&
        !params?.isEmbedContext
      ) {
        const result = await this.saveMarkdownFromMdFile(
          file,
          uploadDetails ? "single" : undefined
        );
        if (uploadDetails && result?.[0]) {
          uploadDetails.savedNode = result[0];
          return await this.finishSingleUpload(uploadDetails, params);
        }
        void this.finishSave(result?.slice(0, 1), {
          isOpenOnSave: params?.isOpenOnSave,
          isEmbedContext: params?.isEmbedContext,
          source: params?.source
        });
        return result?.[0];
      }
      const response = await fileUpload.uploadFileV2(
        file.type,
        file.name,
        new Blob([file], { type: file.type }),
        {
          isGenerateThumbnail: true,
          isErrorToastSuppressed: params?.isErrorToastSuppressed
        }
      );

      if (!response || !response[0].id) {
        return;
      }
      const id = generateResourceId(Resource.node);
      const collections = params?.isEmbedContext
        ? []
        : this.resolveCollections();
      const fileId = response[0].id;
      const metadata = (await parseMetadata(file)) ?? {};
      if (!metadata?.location) {
        metadata.location = await resolveLocation();
      }
      const captureStore = this.get();
      const node = {
        id,
        contentType,
        file: fileId,
        label: resolveFileTitle(captureStore.label, file),
        body: {},
        metadata: {
          ...metadata
        },
        propertyValues: params?.isEmbedContext
          ? []
          : captureStore.propertyValues,
        collections,
        creationContext: params?.isEmbedContext
          ? (params?.creationContext ?? this.get().nodeId)
          : undefined
      } as INodeCapture<IMediaNode>;
      const result = await insertCapturedNodes([node], {
        context: captureAction,
        deferRelations: !!uploadDetails
      });
      if (uploadDetails && result?.[0]) {
        uploadDetails.savedNode = result[0];
        return await this.finishSingleUpload(uploadDetails, params);
      }
      if (!params?.isEmbedContext) {
        await this.saveLinks(id);
      }
      void this.finishSave(result, {
        isOpenOnSave: params?.isOpenOnSave,
        isEmbedContext: params?.isEmbedContext,
        source: params?.source
      });
      return Array.isArray(result) ? result?.[0] : result;
    } finally {
      if (!params?.isEmbedContext) this.setIsSaving(false);
    }
  }

  /** Completes a phone upload using the saved node even after a relation failure. */
  private async finishSingleUpload(
    item: PhoneUploadFile,
    params?: { isOpenOnSave?: boolean; source?: CaptureSaveSource }
  ) {
    const node = item.savedNode;
    if (!node || !(await this.saveUploadDetails([item], "single"))) return;
    void this.finishSave([node], params);
    return node;
  }

  /** Imports a Markdown file, using Capture details when the upload form offers them. */
  async saveMarkdownFromMdFile(file: File, details?: "single" | "multiple") {
    try {
      const text = await file.text();
      const { label, propertyValues } = this.get();
      return this.saveMarkdownFromText(
        text,
        details === "single" ? resolveFileTitle(label, file) : file.name,
        details ? (propertyValues ?? []) : undefined
      );
    } catch (e: any) {
      logger.error({
        at: "CaptureStore - saveMarkdownFromMdFile",
        message: e.message,
        file: file.name
      });
      return;
    }
  }

  async saveMarkdownFromText(
    text: string,
    title?: string,
    uploadProperties?: ICollectionItemPropertyValue[]
  ) {
    const blocks: IBlock[] = textToMdBlocks(text);
    const structure = extractStructureForChildren(blocks);
    const rootStructure = extractRootStructure(structure, hierarchyFactorLimit);
    const id = generateResourceId(Resource.node);
    const collections = this.resolveCollections();
    const rootBlocks = blocks.filter((b) =>
      rootStructure.some(resourceInList(b))
    );
    const mdText = generateMarkdownText(rootBlocks);
    let root: INodeCapture<INode> = {
      id,
      label: title ?? text.split("\n")[0].trim().slice(0, 100),
      propertyValues: uploadProperties ?? [],
      body: "",
      text: mdText,
      mdChildOrder: rootStructure.map((x: any) => x.id),
      contentType: NodeType.NODULAR_MARKDOWN,
      collections
    };
    let remainingResources: INodeCapture<INode>[] = [];
    for (const block of structure) {
      const correspondingContent = blocks.find(resourceInList(block));
      let parent: IRecordId[] = [id];
      if (
        correspondingContent?.contentType &&
        headingNodeTypes.includes(correspondingContent.contentType)
      ) {
        parent = resolveHeadingParent(block.id, structure, [id]);
      }
      let mdText = "";
      if (block.children && block.children.length > 0) {
        const childrenNodes = blocks.filter((b) =>
          block.children?.some(resourceInList(b))
        );
        mdText = generateMarkdownText(childrenNodes);
      }
      remainingResources.push({
        id: block.id,
        contentType: correspondingContent?.contentType ?? NodeType.SIMPLE_TEXT,
        body: correspondingContent?.body,
        label: correspondingContent?.label ?? "",
        text: mdText,
        creationContext: id,
        mdChildOrder: block.children,
        mdParent: parent
      } as INodeCapture<INode>);
    }
    const result: any = await insertCapturedNodes(
      [root, ...remainingResources],
      {
        context: captureAction,
        deferRelations: !!uploadProperties
      }
    );
    return result;
  }

  private async saveMarkdownFileOnce(
    item: ICaptureFile,
    useCaptureDetails?: boolean
  ) {
    if (item.savedNode) return item.savedNode;
    const result = await this.saveMarkdownFromMdFile(
      item.file,
      useCaptureDetails ? "multiple" : undefined
    );
    item.savedNode = result?.[0];
    return item.savedNode;
  }

  /** Reports files that could not be read or uploaded, which stay selected. */
  private isEveryFileSaved(files: ICaptureFile[]) {
    const missing = files.filter((x) => x.contentType && !x.savedNode);
    if (missing.length === 0) return true;
    logger.error({
      at: "CaptureStore.saveMultipleFiles",
      missing: missing.length
    });
    toasts.error("Something went wrong. Please try again later.");
    return false;
  }

  /**
   * Saves each file as its own note. Outside a note, resolves to undefined and
   * keeps Capture open when a file was not saved. With `saveUploadDetails`, the
   * notes that were stored get their details also when another file failed, so
   * leaving the upload does not lose them.
   */
  async saveMultipleFiles(
    files: ICaptureFile[],
    params?: {
      isEmbedContext?: boolean;
      creationContext?: IRecordId;
      uploadProgressId?: string;
      source?: CaptureSaveSource;
      isErrorToastSuppressed?: boolean;
      saveUploadDetails?: boolean;
    }
  ) {
    if (!params?.isEmbedContext) this.setIsSaving(true);
    let filesWithDetails: ICaptureFile[] = [];
    try {
      if (params?.saveUploadDetails) {
        await this.forgetMissingNotes(files);
        filesWithDetails = files;
      }
      if (
        files.every((x) => x.contentType === NodeType.NODULAR_MARKDOWN) &&
        !params?.isEmbedContext
      ) {
        const saves = await Promise.allSettled(
          files.map((item) =>
            this.saveMarkdownFileOnce(item, params?.saveUploadDetails)
          )
        );
        const refused = saves.find((save) => save.status === "rejected");
        if (refused) throw refused.reason;
        const hasDetails = await this.saveUploadDetails(
          filesWithDetails,
          "multiple"
        );
        if (!this.isEveryFileSaved(files) || !hasDetails) return;
        const result = files.flatMap((item) => item.savedNode ?? []);
        void this.finishSave(result, {
          isEmbedContext: params?.isEmbedContext,
          source: params?.source
        });
        return result;
      }
      const pending: { item: ICaptureFile; node: INodeCapture<IMediaNode> }[] =
        [];
      const mediaNodesResult: { id: IRecordId }[] = [];
      let mdNodesResult: any[] = [];
      const captureStore = this.get();
      const collections = params?.isEmbedContext
        ? []
        : this.resolveCollections();
      for (const [index, item] of files.entries()) {
        if (params?.uploadProgressId) {
          const progressElement = document.getElementById(
            params.uploadProgressId
          );
          if (progressElement) {
            progressElement.dataset.progress = `${(index + 1) / files.length}`;
            progressElement.innerHTML = `${index + 1} / ${files.length}`;
          }
        }
        if (!item.contentType) continue;
        if (
          item.contentType === NodeType.NODULAR_MARKDOWN &&
          !params?.isEmbedContext
        ) {
          mdNodesResult.push(
            await this.saveMarkdownFileOnce(item, params?.saveUploadDetails)
          );
          continue;
        }
        if (item.savedNode) {
          mediaNodesResult.push(item.savedNode);
          continue;
        }
        const response = await fileUpload.uploadFileV2(
          item.file.type,
          item.file.name,
          new Blob([item.file], { type: item.file.type }),
          {
            isGenerateThumbnail: true,
            isErrorToastSuppressed: params?.isErrorToastSuppressed
          }
        );
        if (!response) continue;
        if (!response[0].id) continue;
        const fileId = response[0].id;
        const id = generateResourceId(Resource.node);
        const metadata = await parseMetadata(item.file);
        const node = {
          id,
          contentType: item.contentType,
          file: fileId,
          body: {},
          label: item.file.name,
          metadata,
          collections,
          propertyValues: params?.isEmbedContext
            ? []
            : captureStore.propertyValues,
          creationContext: params?.isEmbedContext
            ? (params?.creationContext ?? this.get().nodeId)
            : undefined
        } as INodeCapture<IMediaNode>;
        pending.push({ item, node });
      }
      for (const { item, node } of pending) {
        [item.savedNode] = await insertCapturedNodes(node, {
          context: captureAction,
          deferRelations: params?.saveUploadDetails
        });
        mediaNodesResult.push(item.savedNode);
      }
      const result = [...mediaNodesResult, ...mdNodesResult];
      if (!params?.isEmbedContext) {
        const hasDetails = await this.saveUploadDetails(
          filesWithDetails,
          "multiple"
        );
        if (!this.isEveryFileSaved(files) || !hasDetails) return;
        if (!params?.saveUploadDetails) {
          await this.saveLinksForMultiFileCapture(mediaNodesResult);
        }
      }
      void this.finishSave(result, {
        isEmbedContext: params?.isEmbedContext,
        source: params?.source
      });
      return result;
    } catch (error) {
      await this.saveUploadDetails(filesWithDetails, "multiple");
      throw error;
    } finally {
      if (!params?.isEmbedContext) this.setIsSaving(false);
    }
  }

  /**
   * Forgets notes that were deleted or trashed since an earlier save, so this
   * save stores their files as new notes with everything entered. Throws
   * {@link NoteNotStoredError} when the store cannot tell.
   */
  private async forgetMissingNotes(files: PhoneUploadFile[]) {
    for (const file of files) {
      if (!file.savedNode) continue;
      try {
        const { data } = await datafn.node.query({
          filters: { id: file.savedNode.id },
          limit: 1,
          metadata: { includeArchived: true }
        });
        if (data.length > 0) continue;
      } catch (error) {
        throw new NoteNotStoredError(error);
      }
      file.savedNode = undefined;
      file.savedUploadRelations = undefined;
    }
  }

  /**
   * Completes missing or edited details without replaying accepted writes, and
   * takes back links that an earlier save wrote and the form no longer has.
   */
  private async saveUploadDetails(
    files: PhoneUploadFile[],
    mode: "single" | "multiple"
  ) {
    const { label, propertyValues = [], links = [] } = this.get();
    let refused = false;
    const writeDetail = async (write: () => Promise<unknown>) => {
      try {
        assertDatafnMutationSucceeded(await write());
        return true;
      } catch (error) {
        this.logDraftFailure("saveUploadDetails", error);
        refused = true;
        return false;
      }
    };
    for (const file of files) {
      const node = file.savedNode;
      if (!node) continue;
      if (mode === "single") {
        const title = resolveFileTitle(label, file.file);
        if (title !== node.label) {
          const saved = await writeDetail(() =>
            datafn.node.mutate({
              operation: "merge",
              id: node.id,
              record: { label: title },
              context: resourceAction(Resource.node, ResourceActionType.EDIT)
            })
          );
          if (saved) node.label = title;
        }
      }
      const accepted = (file.savedUploadRelations ??= new Map());
      const saveRelation = async (
        key: string,
        payload: string,
        write: () => Promise<unknown>,
        takeBack?: () => Promise<unknown>
      ) => {
        if (accepted.get(key)?.payload === payload) return;
        if (await writeDetail(write)) accepted.set(key, { payload, takeBack });
      };
      for (const property of propertyValues) {
        await saveRelation(
          `property:${property.id}`,
          JSON.stringify([property.collectionId, property.value]),
          () =>
            persistCapturedNodeRelations(
              [{ id: node.id, propertyValues: [property] }],
              captureAction
            )
        );
      }
      const records = links
        .filter((link) => mode === "single" || link.from === "root")
        .map((link) => {
          const record = this.resolveContentLink(link, node.id);
          if (mode === "multiple") record.location = undefined;
          const key = JSON.stringify([record.in, record.out, record.linkType]);
          return { key, record };
        });
      for (const [key, { takeBack }] of accepted) {
        if (!takeBack || records.some((entry) => entry.key === key)) continue;
        if (await writeDetail(takeBack)) accepted.delete(key);
      }
      for (const { key, record } of records) {
        await saveRelation(
          key,
          JSON.stringify([record.location, record.tags]),
          () => persistContentLinks([record]),
          () => removeContentLink(record)
        );
      }
    }
    if (refused) {
      toasts.error("Note saved, but some details were not saved. Try again.");
    }
    return !refused;
  }

  updateProperty = async (property: ICollectionItemPropertyValue) => {
    let propertyValues = this.get().propertyValues ?? [];
    propertyValues = propertyValues.filter((x) => !isSameResource(x, property));
    this.update((prev) => ({
      ...prev,
      propertyValues: [...propertyValues, property]
    }));
  };

  /**
   * Saves a finished recording as an audio note. With `embedBlockId`, one that
   * could not be converted, uploaded or stored is kept for another try in that
   * embed block. Otherwise only one the store refuses is kept, for the whole
   * Capture. Several of one block, made in different views, are offered one
   * after the other. One discarded during its save is neither kept nor
   * returned. `fillEmbed` puts a stored one into the view it was made in.
   * `embeddedId` is what the block referred to when the recording was made. The
   * thumbnail may still be in the making, so the recording can be discarded
   * from the moment it is finished.
   */
  async saveAudioRecording(
    data: Blob,
    duration: number,
    params?: {
      isOpenOnSave?: boolean;
      isEmbedContext?: boolean;
      embedBlockId?: IRecordId;
      embeddedId?: IRecordId;
      fillEmbed?: FillEmbed;
      creationContext?: IRecordId;
      thumbnailBlob?: Blob | Promise<Blob | undefined>;
      source?: CaptureSaveSource;
    }
  ) {
    const embedBlockId = params?.embedBlockId;
    const recording: IUnsavedRecording = { data, duration };
    if (embedBlockId) {
      recording.embeddedId =
        params && "embeddedId" in params
          ? params.embeddedId
          : this.resolveEmbeddedId(embedBlockId);
      this.savingEmbedRecordings.set(embedBlockId, recording);
    }
    const resolveSavingBlockId = () =>
      [...this.savingEmbedRecordings].find(
        ([, saving]) => saving === recording
      )?.[0];
    if (!params?.isEmbedContext) this.setIsSaving(true);
    try {
      recording.thumbnailBlob = await params?.thumbnailBlob;
      if (this.isDiscardedRecording(data)) return;
      const contentType = "audio/wav";
      const wavData = await convertWebMToWav(data);
      const id = generateResourceId(Resource.node);
      const collections = params?.isEmbedContext
        ? []
        : this.resolveCollections();
      const fileName = generateSimpleRandomId();
      const result = await fileUpload.uploadFileV2(
        contentType,
        `${fileName}.wav`,
        wavData,
        {
          thumbnailBlob: recording.thumbnailBlob
        }
      );
      if (!result) {
        if (embedBlockId) throw new Error("The recording was not uploaded");
        return;
      }
      const fileId = result[0].id;
      const location = await resolveLocation();
      const metadata = await parseMetadata(
        new File([wavData], `${fileName}.wav`, { type: contentType })
      );
      const captureStore = this.get();
      const node: INodeCapture<IMediaNode> = {
        id,
        contentType: NodeType.AUDIO,
        file: fileId,
        metadata: {
          location,
          ...metadata
        },
        collections,
        propertyValues: params?.isEmbedContext
          ? []
          : captureStore.propertyValues,
        creationContext: params?.isEmbedContext
          ? (params?.creationContext ?? this.get().nodeId)
          : undefined,
        label:
          (isValidString(captureStore.label) ? captureStore.label : null) ??
          `Audio Recording - ${new Date().toLocaleString()}`,
        body: {
          duration
        }
      };
      if (this.isDiscardedRecording(data)) return;
      const result2 = await insertCapturedNodes(node, {
        context: captureAction
      });
      if (this.isDiscardedRecording(data)) {
        await removeCapturedNode(id).catch((error) =>
          this.logDraftFailure("discardEmbedRecording", error)
        );
        return;
      }
      if (!params?.isEmbedContext) {
        this.update((prev) => ({ ...prev, unsavedRecording: undefined }));
        await this.saveLinks(id);
      } else {
        const blockId = resolveSavingBlockId() ?? embedBlockId;
        if (blockId) {
          this.dropKeptRecording(blockId, data);
          this.fillEmbed(
            blockId,
            result2?.[0],
            recording,
            blockId === embedBlockId ? params?.fillEmbed : undefined
          );
        }
      }
      void this.finishSave(result2, {
        isOpenOnSave: params?.isOpenOnSave,
        isEmbedContext: params?.isEmbedContext,
        source: params?.source
      });
      return result2?.[0];
    } catch (error) {
      if (this.isDiscardedRecording(data)) return;
      const blockId = resolveSavingBlockId() ?? embedBlockId;
      if (blockId) {
        this.dropKeptRecording(blockId, data);
        const queued = this.queuedEmbedRecordings.get(blockId) ?? [];
        this.queuedEmbedRecordings.set(blockId, [recording, ...queued]);
      } else if (
        !params?.isEmbedContext &&
        error instanceof NoteNotStoredError
      ) {
        this.update((prev) => ({ ...prev, unsavedRecording: recording }));
      }
      throw error;
    } finally {
      const savingBlockId = resolveSavingBlockId();
      if (savingBlockId) this.savingEmbedRecordings.delete(savingBlockId);
      if (embedBlockId) {
        this.offerQueuedRecording(savingBlockId ?? embedBlockId);
        this.dismissEndedHold();
      }
      if (!params?.isEmbedContext) this.setIsSaving(false);
    }
  }

  /**
   *
   * Note: not opening upon save for macOS case because it is causing camera in use indicator to continue to be turned on when the camera is not in use anymore.
   * @param data
   * @param params
   * @returns
   */
  async saveCameraCapture(
    data: Blob,
    params?: {
      deviceInfo?: MediaDeviceInfo | null;
      isMediaDeviceCapture?: boolean;
      source?: CaptureSaveSource;
      isErrorToastSuppressed?: boolean;
    }
  ) {
    logger.debug({
      at: "CaptureStore.saveCameraCapture",
      length: data.size,
      params
    });
    const contentType = "image/jpeg";
    const id = generateResourceId(Resource.node);
    const fileName = generateSimpleRandomId();
    const result = await fileUpload.uploadFileV2(
      contentType,
      `${fileName}.jpeg`,
      data,
      {
        isGenerateThumbnail: true,
        isErrorToastSuppressed: params?.isErrorToastSuppressed
      }
    );
    if (!result) return;
    const fileId = result[0].id;

    const metadata: IImageMetadata | undefined = await parseMetadata(
      new File([data], fileName, { type: contentType })
    );
    const deviceInfo = await getDeviceInfo();
    const location = await resolveLocation();
    const captureStore = this.get();
    const collections = this.resolveCollections();
    const node: INodeCapture<IImageNode> = {
      id,
      contentType: NodeType.IMAGE,
      file: fileId,
      label:
        (isValidString(captureStore.label) ? captureStore.label : null) ??
        `Image Capture - ${new Date().toLocaleString()}`,
      body: {},
      propertyValues: captureStore.propertyValues,
      collections,
      metadata: {
        ...metadata,
        location,
        deviceInfo: {
          deviceLabel: params?.deviceInfo?.label,
          deviceId: params?.deviceInfo?.deviceId,
          model: metadata?.deviceInfo?.model ?? deviceInfo?.model,
          make: metadata?.deviceInfo?.make ?? deviceInfo?.make,
          platform: deviceInfo?.platform
        },
        imageDetails: {
          ...metadata?.imageDetails,
          dateTime: metadata?.imageDetails?.dateTime ?? new Date().toISOString()
        }
      }
    };
    const result2 = await insertCapturedNodes(node, {
      context: captureAction
    });
    await this.saveLinks(id);
    const ctx = get(context);
    if (
      params?.isMediaDeviceCapture &&
      ctx.isEmbed === true &&
      ctx.os === OperatingSystem.MACOS
    ) {
      return result2;
    }
    void this.finishSave(result2, { source: params?.source });
  }

  async saveWebpage(
    text: string,
    params?: {
      contentType?: NodeType;
      isOpenOnSave?: boolean;
      isEmbedContext?: boolean;
      creationContext?: IRecordId;
    }
  ) {
    const urlData = resolveUrlData(text);
    if (urlData?.convertToEmbedUrl) {
      text = urlData.convertToEmbedUrl(text);
    }
    const contentType = params?.contentType ?? NodeType.WEB_PAGE;
    let label = resolveWebpageLabel(text);
    let url = text;
    const creationContext = params?.isEmbedContext
      ? (params?.creationContext ?? this.get().nodeId)
      : undefined;
    const body = {
      hash: "",
      description: ""
    };
    let metadata: Record<string, unknown> | undefined = undefined;
    const accountVal = account.get();
    if (accountVal?.dataMode === UserDataMode.CLOUD) {
      if (
        contentType === NodeType.YOUTUBE_VIDEO ||
        contentType === NodeType.YOUTUBE_SHORT
      ) {
        const youtubeMetadata = await fetchYouTubeMetadata(text);
        if (youtubeMetadata) {
          label = youtubeMetadata.title;
          metadata = {
            authorName: youtubeMetadata.author_name,
            authorUrl: youtubeMetadata.author_url,
            thumbnailUrl: youtubeMetadata.thumbnail_url
          };
        }
      } else if (!params?.isEmbedContext) {
        url = resolveUrl(text);
      }
    }
    const node = {
      contentType,
      label,
      url,
      creationContext,
      body,
      metadata
    } as INodeCapture<IWebPage | IClip>;
    const result = await insertCapturedNodes(node, {
      context: captureAction
    });
    void this.finishSave(result, {
      isOpenOnSave: params?.isOpenOnSave,
      isEmbedContext: params?.isEmbedContext
    });
    return Array.isArray(result) ? result?.[0] : result;
  }

  /**
   * Runs {@link postSave} for a note that is already saved. A failure means the
   * draft was not cleared, so it is reported as that and never as a failed note.
   */
  private async finishSave(
    ...args: Parameters<ActiveCaptureStore["postSave"]>
  ) {
    try {
      await this.postSave(...args);
    } catch (error) {
      this.logDraftFailure("finishSave", error);
      toasts.error("Note saved, but its draft is still in your drafts.");
    }
  }

  /** Stops further draft writes and turns pending ones into writes of an earlier draft. */
  private markDraftSaved() {
    this.savedVersion = this.draftVersion;
    this.draftVersion += 1;
    this.update((prev) => ({ ...prev, isAvoidSaveLeaks: true }));
  }

  async postSave(
    result: any,
    params?: {
      isEmbedContext?: boolean;
      isOpenOnSave?: boolean;
      /** Capture the save started from; only its surface closes. */
      source?: CaptureSaveSource;
    }
  ) {
    logger.debug({ at: "CaptureStore.postSave", result, params });
    const node = result?.[0];
    const captureState = this.get();
    if (!result || result.error || !node || !node.id) {
      logger.error({ at: "CaptureStore.postSave", result });
      toasts.error("Something went wrong. Please try again later.");
      return;
    }

    const onSaved = params?.source?.onSaved;
    if (onSaved && !params?.isEmbedContext) {
      for (const record of result) {
        appStore.addToRecents({
          record,
          type: Resource.node,
          timestamp: new Date()
        });
      }
      onSaved(result);
      this.markDraftSaved();
      await this.deletePermanently();
      return;
    }

    const shouldOpenUponSave =
      params?.isOpenOnSave ??
      uiState.getState(UIState.openNodesUponSave, {
        scope: UIStateScope.PRODUCT
      }) ??
      true;
    const linkedCollectionId = resolveLinkedCollectionId(captureState);
    const shouldReturnToLinkedCollection = Boolean(linkedCollectionId);

    const viewStore = get(view);
    if (result.length === 1) {
      appStore.addToRecents({
        record: node,
        type: Resource.node,
        timestamp: new Date()
      });
      handleSingleNodePostSave({
        node,
        isEmbedContext: params?.isEmbedContext,
        isConstrainedWidth: viewStore.isConstrainedWidth,
        shouldOpenUponSave,
        linkedCollectionId,
        shouldReturnToLinkedCollection,
        source: params?.source
      });
    } else if (!viewStore.isConstrainedWidth && !params?.isEmbedContext) {
      toasts.success(`${result.length} nodes saved successfully!`);
    }
    if (params?.isEmbedContext) return;
    closeCaptureAfterSave(
      result.length === 1 &&
        (shouldOpenUponSave || shouldReturnToLinkedCollection),
      params?.source
    );
    this.markDraftSaved();
    await this.deletePermanently();
  }

  private resolveContentLink(link: ICaptureLink, rootId: IRecordId) {
    return {
      in: link.from === "root" ? rootId : link.from,
      out: link.to,
      linkType: link.linkType,
      toType: link.toType,
      location: link.location,
      tags: link.tags
    };
  }

  private async saveLinks(rootId: IRecordId) {
    const val = this.get();
    const rootLinks = [
      ...(val.links ? val.links.filter((x) => x.from === "root") : [])
    ].map((x) => {
      return { ...x, from: rootId };
    });
    const blockLinks = val.links?.filter((x) => x.from !== "root");
    logger.debug({ at: "CaptureStore.saveLinks", rootLinks, blockLinks, val });
    if (!isValidArrayWithData(rootLinks) && !isValidArrayWithData(blockLinks))
      return;
    const links = [...(rootLinks ?? []), ...(blockLinks ?? [])].map((link) =>
      this.resolveContentLink(link, rootId)
    );
    logger.log({ at: "CaptureStore.save", rootLinks, blockLinks, links });
    return persistContentLinks(links);
  }

  private async saveLinksForMultiFileCapture(nodes: any[]) {
    const val = this.get();
    const rootLinks = [
      ...(val.links ? val.links.filter((x) => x.from === "root") : [])
    ];
    if (!isValidArrayWithData(rootLinks)) return;
    let links: any[] = [];
    nodes.forEach((node) => {
      links.push(
        ...(rootLinks.map((x) => ({
          in: node.id,
          out: x.to,
          linkType: x.linkType,
          toType: x.toType,
          tags: x.tags
        })) ?? [])
      );
    });
    return persistContentLinks(links);
  }

  async saveMarkdownCapture(params?: { source?: CaptureSaveSource }) {
    const val = this.get();

    const ctx = get(context);
    const location = await resolveLocation();
    let metadata = {
      location
    };
    logger.log({ at: "CaptureStore.saveMarkdownCapture", val, metadata });

    const id = val.nodeId ?? generateResourceId(Resource.node);
    const collections = this.resolveCollections();
    let root: INodeCapture<INode> = {
      id,
      label: val.label ?? "",
      propertyValues: val.propertyValues,
      body: "",
      contentType: NodeType.NODULAR_MARKDOWN,
      metadata,
      collections
    };

    let remainingResources: INodeCapture<INode>[] = [];
    if (val.body && "blocks" in val.body) {
      const resolvedChildrenWithStructure =
        val.childrenWithStructure.length > 0
          ? val.childrenWithStructure
          : extractStructureForChildren(val.body.blocks);
      const resolvedRootStructure =
        val.rootStructure.length > 0
          ? val.rootStructure
          : extractRootStructure(
              resolvedChildrenWithStructure,
              hierarchyFactorLimit
            ).map((x) => x.id);
      logger.log({
        at: "CaptureStore.saveMarkdownCapture.structure",
        captureId: val.id,
        label: val.label,
        blockCount: val.body.blocks.length,
        rootStructureLength: resolvedRootStructure.length,
        childrenWithStructureLength: resolvedChildrenWithStructure.length,
        firstBlock: val.body.blocks[0]
      });
      let data;
      let contentType;
      let name;
      for (let block of val.body.blocks) {
        if (isMediaGridBlock(block)) {
          const filesResult = await datafn.file.query({
            filters: {
              id: block.body.items.map((item: IMediaGridItem) => item.file)
            }
          });
          const files = filesResult.data as IFile[];
          for (let item of block.body.items) {
            const file = files.find(resourceInList(item.file));
            if (!file) continue;
            if (!file.url) continue;
            data = await fetch(file.url).then((r) => r.blob());
            contentType = file.type;
            name = file.name ?? file.label ?? file.id;
            const result = await fileUpload.uploadFileV2(
              contentType,
              name,
              data
            );
            if (result) {
              item.file = result[0].id;
            }
          }
        }
      }
      let mdText = "";
      if (resolvedRootStructure.length > 0) {
        const rootBlocks = val.body.blocks.filter((b) =>
          resolvedRootStructure.some(resourceInList(b))
        );
        mdText = generateMarkdownText(rootBlocks);
      }
      root = {
        ...root,
        mdChildOrder: resolvedRootStructure,
        text: mdText
      };

      for (let block of resolvedChildrenWithStructure) {
        const correspondingContent = val.body.blocks.find(
          (b) => b.id === block.id
        );
        let parent: IRecordId[] = [id];
        if (
          correspondingContent?.contentType &&
          headingNodeTypes.includes(correspondingContent.contentType)
        ) {
          parent = resolveHeadingParent(
            block.id,
            resolvedChildrenWithStructure,
            [id]
          );
        }

        let mdText = "";
        if (block.children && block.children.length > 0) {
          const childrenNodes = val.body.blocks.filter((b) =>
            block.children?.includes(b.id)
          );
          mdText = generateMarkdownText(childrenNodes);
        }
        remainingResources.push({
          id: block.id,
          contentType:
            correspondingContent?.contentType ?? NodeType.SIMPLE_TEXT,
          body: correspondingContent?.body ?? "",
          label: correspondingContent?.label ?? "",
          text: mdText,
          metadata: correspondingContent?.metadata,
          creationContext: id,
          mdChildOrder: block.children,
          mdParent: parent
        });
      }
    }

    let result: any = await insertCapturedNodes([root, ...remainingResources], {
      context: captureAction
    });
    await this.saveLinks(id);
    void this.finishSave(result.slice(0, 1), { source: params?.source });
    return result;
  }

  async saveCalendarNotes(params: {
    date: Date;
    scale: TimeScaleUnit;
    template?: IMarkdownTemplate;
  }) {
    try {
      let blocks: IBlock[] = [];
      let rootStructure: IRecordId[] = [];
      let childrenWithStructure: INodeStructure[] = [];
      const template = params.template;

      if (template) {
        const idMapping = new Map<string, IRecordId>();
        if ("blocks" in template.body) {
          template.body.blocks.forEach((block) => {
            idMapping.set(
              block.id.toString(),
              generateResourceId(Resource.node)
            );
          });
        }
        const replaceIds = (ids: IRecordId[] | undefined): IRecordId[] => {
          if (!ids) return [];
          return ids.map((id) => idMapping.get(id.toString()) || id);
        };

        blocks =
          template.body.blocks?.map((block) => ({
            ...block,
            id: idMapping.get(block.id.toString()) || block.id
          })) || [];

        rootStructure = replaceIds(template.rootStructure);

        childrenWithStructure = template.childrenWithStructure.map((block) => ({
          ...block,
          id: idMapping.get(block.id.toString()) || block.id,
          children: replaceIds(block.children)
        }));
      }

      const location = await resolveLocation();
      let metadata = {
        location
      };
      logger.log({
        at: "CaptureStore.saveCalendarNotes",
        val: template,
        metadata
      });
      const id = resolveCalendarNotesId(params.date, params.scale);
      let root: INodeCapture<INode> = {
        id,
        contentType: NodeType.NODULAR_MARKDOWN,
        label: `Calendar ${params.scale.toLowerCase()} notes - ${formatDate(params.date, params.scale)}`,
        body: "",
        metaType: NodeMetaType.CALENDAR_NOTES,
        date: getUtcSafeDay(params.date),
        mdChildOrder: []
      };

      let remainingResources: INodeCapture<INode>[] = [];
      if (blocks.length > 0) {
        let mdText = "";
        if (rootStructure.length > 0) {
          const rootBlocks = blocks.filter((b) =>
            rootStructure.some(resourceInList(b))
          );
          mdText = generateMarkdownText(rootBlocks);
        }
        root = {
          ...root,
          mdChildOrder: rootStructure,
          text: mdText
        };

        for (let block of childrenWithStructure) {
          const correspondingContent = blocks.find((b) => b.id === block.id);
          let parent: IRecordId[] = [id];
          if (
            correspondingContent?.contentType &&
            headingNodeTypes.includes(correspondingContent.contentType)
          ) {
            parent = resolveHeadingParent(block.id, childrenWithStructure, [
              id
            ]);
          }
          let mdText = "";
          if (block.children && block.children.length > 0) {
            const childrenNodes = blocks.filter((b) =>
              block.children?.includes(b.id)
            );
            mdText = generateMarkdownText(childrenNodes);
          }
          remainingResources.push({
            id: block.id,
            contentType:
              correspondingContent?.contentType ?? NodeType.SIMPLE_TEXT,
            body: correspondingContent?.body ?? "",
            label: correspondingContent?.label ?? "",
            text: mdText,
            metadata: correspondingContent?.metadata,
            creationContext: id,
            mdChildOrder: block.children,
            mdParent: parent
          });
        }
      }

      let result: any = await insertCapturedNodes(
        [root, ...remainingResources],
        {
          context: captureAction
        }
      );
      return result;

      function formatDate(date: Date, scale: TimeScaleUnit) {
        if (scale === TimeScaleUnit.YEAR) {
          return date.toLocaleDateString("en-US", {
            year: "numeric"
          });
        } else if (scale === TimeScaleUnit.MONTH) {
          return date.toLocaleDateString("en-US", {
            year: "numeric",
            month: "long"
          });
        } else {
          return date.toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric"
          });
        }
      }
    } catch (e) {
      logger.error({
        at: "CaptureStore.saveCalendarNotes",
        error: e
      });
      throw e;
    }
  }

  private resolveCollections() {
    try {
      const val = this.get();
      const collections = val.links
        ?.filter(
          (x) =>
            x.from === "root" &&
            (x.toType === Resource.collection ||
              determineResourceType(x.to) === Resource.collection)
        )
        .map((x) => x.to);
      return collections ?? [];
    } catch (e) {
      logger.error({ at: "CaptureStore.resolveCollections", error: e });
      return [];
    }
  }
}
