import { expect, test, type Locator, type Page } from "@playwright/test";
import { LibraryTab, openLibraryAndTab, runCommand } from "../utils/helpers";
import { resolveRepoFsImportPath } from "../utils/repo-fs";
import {
  getResourceRecordsContainer,
  getResourceThumbnail,
  getResourceThumbnailByLabel,
  requireResourceBrowseContract
} from "../utils/resource-matrix";

const datafnStorePath = resolveRepoFsImportPath("client/datafn/datafn.store.ts");
const resourceSearchPath = resolveRepoFsImportPath(
  "client/shared-state/resources/resource-search.ts"
);

/** Waits until the local resource search the command bar uses returns the node. */
export async function waitForSearchHit(page: Page, query: string, id: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ resourceSearchPath, query }) => {
            const { searchResources } = await import(resourceSearchPath);
            const hits: { id: string }[] = await searchResources({
              query,
              limit: 20
            });
            return hits.map((hit) => hit.id);
          },
          { resourceSearchPath, query }
        ),
      {
        message: `local search for "${query}" returns note ${id}`,
        timeout: 15_000
      }
    )
    .toContain(id);
}

/** Reads a note's stored star, returning undefined if DataFn cannot find the note. */
export async function readNodeStarred(page: Page, id: string) {
  return page.evaluate(
    async ({ datafnStorePath, id }) => {
      const { datafn } = await import(datafnStorePath);
      const result = await datafn.node.query({ filters: { id } });
      const note = result.data?.[0];
      return note ? Boolean(note.isStarred) : undefined;
    },
    { id, datafnStorePath }
  );
}

/** Locates the star action of the open node menu. */
export function getNodeStarMenuItem(page: Page) {
  return page.locator(".popover [data-context-menu-item-id='star']");
}

/** Supported entry points for opening the memory Capture surface. */
export type CaptureEntryPoint = "command" | "ui";

/** A 32 x 32 opaque PNG, so the thumbnail and the original have pixels. */
const IMAGE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mM4oaFBU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULABo2YD0ttAhSAAAAAElFTkSuQmCC",
  "base64"
);

/** Options for creating a memory node through the shared Capture workflow. */
export interface CreateMemoryNodeOptions {
  content?: string;
  close?: boolean;
  entryPoint?: CaptureEntryPoint;
  expectSavedNotification?: boolean;
  label?: string;
  prefix?: string;
  title?: string;
}

function resolveNodeLabel(options: CreateMemoryNodeOptions) {
  return options.label ?? `${options.prefix ?? "E2E node"} ${Date.now()}`;
}

/** Locates the editable body textbox inside Capture. */
export function getCaptureBody(page: Page) {
  return page
    .getByTestId("capture-editor")
    .getByRole("textbox")
    .and(page.locator('[contenteditable]:not([contenteditable="false"])'))
    .first();
}

/** Resolve the editable textbox inside Capture after the editor mounts. */
async function resolveCaptureEditor(page: Page): Promise<Locator> {
  const editor = getCaptureBody(page);
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await expect(editor).toBeEditable();
  return editor;
}

/** Block external Google authentication requests during memory-domain tests. */
export async function blockExternalAuthRequests(page: Page) {
  await page.route("**/*", (route) => {
    if (/accounts\.google\.com/i.test(route.request().url())) {
      route.abort();
      return;
    }
    route.continue();
  });
}

/** Clicks the toolbar Capture button, which opens and closes Capture. */
async function clickCaptureButton(page: Page) {
  await page
    .getByRole("button", { name: /^Capture$/i })
    .first()
    .click({ noWaitAfter: true, timeout: 10_000 });
}

/** Open Capture through the requested product entry point. */
export async function openCapture(
  page: Page,
  entryPoint: CaptureEntryPoint = "command"
) {
  if (entryPoint === "command") {
    await runCommand(page, "Capture");
  } else {
    await clickCaptureButton(page);
  }
  await page.getByTestId("capture-editor").waitFor({
    state: "visible",
    timeout: 15_000
  });
}

/** Closes Capture with the same toolbar button that opens it, without saving. */
export async function dismissCapture(page: Page) {
  await clickCaptureButton(page);
  await expect(page.getByTestId("capture-editor")).toBeHidden();
}

/** A stored Capture draft, as the drafts selector lists it. */
export type StoredCaptureDraft = {
  id: string;
  label?: string;
  body?: unknown;
};

/** Reads every stored Capture draft through DataFn. */
export async function readCaptureDrafts(
  page: Page
): Promise<StoredCaptureDraft[]> {
  return page.evaluate(
    async ({ datafnStorePath }) => {
      const { datafn } = await import(datafnStorePath);
      const result = await datafn.capture.query({});
      return (result.data ?? []).map((draft: StoredCaptureDraft) => ({
        id: draft.id,
        label: draft.label,
        body: draft.body
      }));
    },
    { datafnStorePath }
  );
}

/** Reads the labels of stored top-level notes through DataFn, skipping markdown blocks. */
export async function readNodeLabels(page: Page): Promise<string[]> {
  return page.evaluate(
    async ({ datafnStorePath }) => {
      const { datafn } = await import(datafnStorePath);
      const result = await datafn.node.query({});
      return (result.data ?? [])
        .filter((node: { parent?: string | null }) => !node.parent)
        .map((node: { label?: string }) => node.label ?? "");
    },
    { datafnStorePath }
  );
}

/** A file to upload through Capture, with the file input's accept fragment. */
export type CaptureUpload = {
  name: string;
  mimeType: string;
  buffer: Buffer;
  accept: string;
};

/** Uploads a file through Capture and verifies its editable record title. */
export async function captureFile(
  page: Page,
  file: CaptureUpload,
  entryPoint: CaptureEntryPoint = "command"
) {
  await openCapture(page, entryPoint);
  await page.locator('[data-value="UPLOAD"]').first().click({ timeout: 5_000 });
  await page
    .locator(`input[type="file"][accept*="${file.accept}"]`)
    .first()
    .setInputFiles({
      name: file.name,
      mimeType: file.mimeType,
      buffer: file.buffer
    });
  await expect(page.getByTestId("resource-record-surface")).toBeVisible({
    timeout: 30_000
  });
  await expect(
    page
      .getByTestId("node-context-title")
      .and(
        page.getByRole("button", { name: `Rename: ${file.name}`, exact: true })
      )
  ).toBeVisible({ timeout: 30_000 });
}

/** Uploads a test PNG through Capture and verifies its editable record title. */
export async function captureImage(page: Page, fileName: string) {
  await captureFile(page, {
    name: fileName,
    mimeType: "image/png",
    buffer: IMAGE_PNG,
    accept: ".png"
  });
}

/** Fill the active Capture editor with node content and an optional title. */
export async function fillCapture(page: Page, content: string, title?: string) {
  if (title) {
    const titleEditor = page.locator("#capture-title").first();
    await titleEditor.waitFor({ state: "visible", timeout: 15_000 });
    await titleEditor.click({ timeout: 5_000 });
    await page.keyboard.type(title, { delay: 20 });
  }

  const editor = await resolveCaptureEditor(page);
  await editor.fill(content);
  await expect(editor).toHaveText(content);
}

/** Save the active Capture and optionally close the Capture surface. */
export async function saveCapture(
  page: Page,
  options: { close?: boolean; expectSavedNotification?: boolean } = {}
) {
  const saveButton = page
    .getByTestId("capture-save-button")
    .or(page.getByRole("button", { name: /^Save$/i }))
    .first();
  await expect(saveButton).toBeVisible({ timeout: 10_000 });
  await saveButton.click({ timeout: 10_000 });

  if (options.expectSavedNotification) {
    await expect(
      page.getByText(/Node saved|saved successfully/i).first()
    ).toBeVisible({ timeout: 20_000 });
  }

  if (!options.close) {
    await expect(saveButton).toBeHidden({ timeout: 20_000 });
    return;
  }

  const closeButton = page.getByRole("button", { name: /^Close$/i }).first();
  await expect(async () => {
    if (await closeButton.isVisible().catch(() => false)) {
      await expect(closeButton).toBeVisible({ timeout: 500 });
      return;
    }
    await expect(saveButton).toBeHidden({ timeout: 500 });
  }, "capture save completes or exposes the close action").toPass({
    timeout: 20_000
  });
  const closeButtonVisible = await closeButton
    .waitFor({ state: "visible", timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (closeButtonVisible) {
    await closeButton.click({ timeout: 5_000 });
  } else {
    await page.keyboard.press("Escape").catch(() => null);
    await page.keyboard.press("Escape").catch(() => null);
  }
  await expect(page.getByTestId("capture-editor")).toBeHidden({
    timeout: 10_000
  });
}

/** Create a memory node through Capture and return its identifying label. */
export async function createNodeViaCapture(
  page: Page,
  options: CreateMemoryNodeOptions | string = {}
) {
  const resolvedOptions =
    typeof options === "string" ? { label: options } : options;
  const label = resolveNodeLabel(resolvedOptions);
  await openCapture(page, resolvedOptions.entryPoint);
  await fillCapture(
    page,
    resolvedOptions.content ?? label,
    resolvedOptions.title
  );
  await saveCapture(page, {
    close: resolvedOptions.close ?? true,
    expectSavedNotification: resolvedOptions.expectSavedNotification
  });
  return label;
}

/** Create multiple memory nodes through Capture and return their labels. */
export async function createNodesViaCapture(
  page: Page,
  count: number,
  options: CreateMemoryNodeOptions = {}
) {
  const labels: string[] = [];
  const prefix = options.label ?? options.prefix ?? "E2E node";
  for (let index = 1; index <= count; index += 1) {
    labels.push(
      await createNodeViaCapture(page, {
        ...options,
        label: undefined,
        prefix: `${prefix} ${index}`
      })
    );
  }
  return labels;
}

/** Open the Library Nodes resource browser. */
export async function openNodesLibrary(page: Page) {
  await openLibraryAndTab(page, LibraryTab.Nodes);
  const contract = requireResourceBrowseContract(
    test.info().project.name,
    "node"
  );
  await expect(getResourceRecordsContainer(page, contract)).toBeVisible({
    timeout: 15_000
  });
}

/** Assert the node record opened by Capture is visible with its saved data. */
export async function expectSavedNodeRecordVisible(
  page: Page,
  nodeName: string
) {
  const recordSurface = page.getByTestId("resource-record-surface");
  await expect(recordSurface).toBeVisible({ timeout: 20_000 });
  await expect(
    recordSurface.getByText(nodeName, { exact: true }).first()
  ).toBeVisible({ timeout: 20_000 });
}

/** Close the active resource record before reopening it through Library. */
export async function closeNodeRecord(page: Page) {
  const recordSurface = page.getByTestId("resource-record-surface");
  const closeButton = page.getByTestId("top-bar-close");
  await expect(closeButton).toBeVisible({ timeout: 10_000 });
  await closeButton.click({ timeout: 5_000 });
  await expect(recordSurface).toBeHidden({ timeout: 10_000 });
}

/** Assert that a named node is present in the Library Nodes browser. */
export async function expectNodeVisibleInLibrary(page: Page, nodeName: string) {
  await openNodesLibrary(page);
  await expect(getResourceThumbnailByLabel(page, nodeName)).toBeVisible({
    timeout: 20_000
  });
}

/** Locate a named node in the active record's Links panel. */
export function getLinkedNodeItem(page: Page, nodeName: string) {
  return page
    .getByTestId(/^node-link-item:/)
    .filter({ hasText: nodeName })
    .first();
}

/** Locate a named resource in the active linking search results. */
export function getLinkSearchResult(page: Page, resourceName: string) {
  return page
    .getByTestId("link-search-result")
    .filter({ visible: true })
    .filter({ hasText: resourceName })
    .first();
}

/** Open a named node record from the Library Nodes browser. */
export async function openNodeRecordFromLibrary(page: Page, nodeName: string) {
  await openNodesLibrary(page);
  await getResourceThumbnailByLabel(page, nodeName).click({ timeout: 5_000 });
  await expect(page.getByTestId("resource-record-surface")).toBeVisible({
    timeout: 15_000
  });
}

/** Open a node record by its resource id from the Library Nodes browser. */
export async function openNodeRecordFromLibraryById(
  page: Page,
  nodeId: string
) {
  await openNodesLibrary(page);
  await getResourceThumbnail(page, nodeId).click({ timeout: 5_000 });
  await expect(page.getByTestId("resource-record-surface")).toBeVisible({
    timeout: 15_000
  });
}
