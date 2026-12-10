import type { Locator, Page } from "@playwright/test";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isStaticE2EBuild } from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import { ensureInAppOnHome, isCloudAuthModeActive } from "../utils/helpers";
import {
  blockExternalAuthRequests,
  captureFile,
  closeNodeRecord,
  openNodeRecordFromLibrary
} from "./memory-test-helpers";

const pdfFixturePath = path.resolve(
  __dirname,
  "..",
  "fixtures",
  "files",
  "Lorem_ipsum.pdf"
);
const highlightedWord = "versions";
const comment = "E2E PDF reading note";
/** Unlabelled PDF toolbar order: highlight, underline, strikethrough, comment, search, zoom in. */
const ZOOM_IN_BUTTON_INDEX = 5;
/** Unlabelled selection toolbar order (resolveAnnotationModes): highlight, underline, strikethrough, comment. */
const HIGHLIGHT_BUTTON_INDEX = 0;
const COMMENT_BUTTON_INDEX = 3;

/** Opens the PDF viewer through the record's first view tab. */
async function openPdfContent(page: Page) {
  const pdfTab = page.getByRole("tablist").first().getByRole("tab").first();
  await expect(pdfTab).toBeVisible({ timeout: 10_000 });
  await pdfTab.click();
  await expect(pdfTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#viewerContainer")).toBeVisible({
    timeout: 60_000
  });
}

/** Opens the record's bookmarks list from its details card. */
async function openBookmarks(page: Page) {
  const card = page.getByRole("button", { name: /^Bookmarks \d+$/ });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.click();
}

/** Selects a word through PDF.js's text layer and exposes annotation actions. */
async function selectPdfWord(page: Page, word: string, useLastMatch = false) {
  const matches = page
    .locator('.page[data-page-number="1"] .textLayer span')
    .filter({ hasText: new RegExp(`\\b${word}\\b`, "i") });
  const text = useLastMatch ? matches.last() : matches.first();
  await expect(text).toBeVisible({ timeout: 30_000 });
  await text.scrollIntoViewIfNeeded();
  const point = await text.evaluate((element, word) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const index =
        node.textContent?.toLowerCase().indexOf(word.toLowerCase()) ?? -1;
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    throw new Error(`PDF word not found: ${word}`);
  }, word);
  await page.mouse.dblclick(point.x, point.y);
  const toolbar = page.locator('[data-pdf-annotation-overlay][role="toolbar"]');
  await expect(toolbar).toBeVisible();
  return toolbar;
}

/** Uploads a distinct PDF through Capture and opens its content. */
async function uploadPdf(page: Page) {
  await blockExternalAuthRequests(page);
  await ensureInAppOnHome(page);
  const fileName = `E2E PDF annotations ${randomUUID()}.pdf`;
  await captureFile(
    page,
    {
      name: fileName,
      mimeType: "application/pdf",
      buffer: await readFile(pdfFixturePath),
      accept: ".pdf"
    },
    "ui"
  );
  await openPdfContent(page);
  return fileName;
}

/** Creates a highlight and verifies its immediate bookmark feedback. */
async function highlightPdf(page: Page) {
  const toolbar = await selectPdfWord(page, highlightedWord, true);
  await toolbar.getByRole("button").nth(HIGHLIGHT_BUTTON_INDEX).click();
  const highlight = page
    .locator('.page[data-page-number="1"] [data-annottype="HIGHLIGHT"]')
    .first();
  await expect(highlight).toBeVisible();
  await expect(highlight).toBeInViewport();

  await openBookmarks(page);
  await expect(
    page.getByRole("button").filter({ hasText: highlightedWord }).first()
  ).toBeVisible();
}

/** Enters a new comment through the PDF annotation toolbar. */
async function enterComment(page: Page) {
  const commentToolbar = await selectPdfWord(page, "Lorem");
  await commentToolbar.getByRole("button").nth(COMMENT_BUTTON_INDEX).click();
  const editor = page.getByPlaceholder("Enter your comment");
  await expect(editor).toBeVisible();
  await expect(
    page
      .locator("[data-pdf-annotation-overlay]")
      .filter({ has: editor })
      .getByRole("button", { name: "Save", exact: true }),
    "a new comment editor opens in Save mode"
  ).toBeVisible();
  await editor.fill(comment);
  await expect(editor).toHaveValue(comment);
  return editor;
}

/** Asserts that creating a new comment offers Save and persists a bookmark. */
async function saveComment(page: Page, editor: Locator) {
  const overlay = page
    .locator("[data-pdf-annotation-overlay]")
    .filter({ has: editor });
  const save = overlay.getByRole("button", { name: "Save", exact: true });
  try {
    await expect(save).toBeVisible();
  } catch (error) {
    test.fail(
      await overlay
        .getByRole("button", { name: "Update", exact: true })
        .isVisible(),
      "TIDY-860: the new comment editor shows Update instead of Save while typing, so new comments cannot be saved"
    );
    throw error;
  }
  await save.click();
  await expect(editor).toBeHidden();

  await openBookmarks(page);
  await expect(
    page.getByRole("button").filter({ hasText: comment }).first()
  ).toBeVisible();
}

/** Verifies durable bookmarks and rendered highlights after reopening. */
async function expectRestoredAnnotations(page: Page, fileName: string) {
  await openNodeRecordFromLibrary(page, fileName);
  await openPdfContent(page);
  await openBookmarks(page);
  const bookmark = page
    .getByRole("button")
    .filter({ hasText: highlightedWord })
    .first();
  await expect(bookmark).toBeVisible({ timeout: 60_000 });
  const highlight = page
    .locator('.page[data-page-number="1"] [data-annottype="HIGHLIGHT"]')
    .first();
  await expect(highlight).toBeVisible();
  await expect(highlight).toHaveAttribute("data-annottype", "HIGHLIGHT");
  return { bookmark, highlight };
}

/** Verifies bookmark navigation from an offscreen PDF passage. */
async function expectBookmarkNavigation(
  page: Page,
  bookmark: Locator,
  highlight: Locator
) {
  const pdfToolbar = page
    .locator("#viewer-parent")
    .locator("xpath=../../following-sibling::div");
  const zoomIn = pdfToolbar.getByRole("button").nth(ZOOM_IN_BUTTON_INDEX);
  for (let zoom = 0; zoom < 10; zoom += 1) {
    await zoomIn.click();
  }
  await page.locator("#viewerContainer").evaluate((viewer) => {
    viewer.scrollTop = 0;
  });
  await expect(highlight).not.toBeInViewport();
  const highlightClasses = await highlight.evaluate((element) => [
    ...element.classList
  ]);
  const rejectedSelectors: string[] = [];
  page.on("pageerror", (error) => {
    const selector = /'([^']*)' is not a valid selector/.exec(
      error.message
    )?.[1];
    if (selector) rejectedSelectors.push(selector);
  });
  await bookmark.click();
  try {
    await expect(highlight).toBeInViewport({ timeout: 15_000 });
  } catch (error) {
    test.fail(
      highlightClasses.some(
        (name) => name.includes(":") && rejectedSelectors.includes(`.${name}`)
      ),
      "TIDY-859: scrollToAnnot builds an invalid class selector from annotation ids containing ':', so bookmark clicks don't scroll to the passage"
    );
    throw error;
  }
  await expect(highlight).toHaveAttribute("data-annottype", "HIGHLIGHT");
  await expect(page.locator('.page[data-page-number="1"]')).toBeInViewport();
}

test.describe("memory - PDF annotation durability @creation", () => {
  test.skip(isStaticE2EBuild, "PDF fixtures require the Vite dev build");
  test.use({ viewport: { width: 1512, height: 600 } });

  test("offline PDF highlights survive reload", async ({ page }) => {
    test.skip(
      isCloudAuthModeActive(),
      "This case exercises local-only PDF persistence"
    );
    test.setTimeout(180_000);
    const fileName = await uploadPdf(page);
    await highlightPdf(page);
    await closeNodeRecord(page);
    await page.reload();
    await ensureInAppOnHome(page);
    await expectRestoredAnnotations(page, fileName);
  });

  test("selecting a PDF highlight bookmark scrolls to its passage", async ({
    page
  }) => {
    test.skip(
      isCloudAuthModeActive(),
      "This regression uses a fresh offline workspace"
    );
    test.setTimeout(180_000);
    const fileName = await uploadPdf(page);
    await highlightPdf(page);
    await closeNodeRecord(page);
    await page.reload();
    await ensureInAppOnHome(page);
    const { bookmark, highlight } = await expectRestoredAnnotations(
      page,
      fileName
    );
    await expectBookmarkNavigation(page, bookmark, highlight);
  });

  test("new PDF comments can be saved and reopened", async ({ page }) => {
    test.skip(
      isCloudAuthModeActive(),
      "This regression uses a fresh offline workspace"
    );
    test.setTimeout(120_000);
    const fileName = await uploadPdf(page);
    const editor = await enterComment(page);
    await saveComment(page, editor);
    await closeNodeRecord(page);
    await page.reload();
    await ensureInAppOnHome(page);
    await openNodeRecordFromLibrary(page, fileName);
    await openPdfContent(page);
    await openBookmarks(page);
    await expect(
      page.getByRole("button").filter({ hasText: comment }).first()
    ).toBeVisible();
  });
});
