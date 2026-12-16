import type { Page } from "@playwright/test";
import { isStaticE2EBuild } from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import { ensureInAppOnHome, isCloudAuthModeActive } from "../utils/helpers";
import {
  blockExternalAuthRequests,
  dismissCapture,
  getCaptureBody,
  openCapture,
  readCaptureDrafts,
  readNodeLabels
} from "./memory-test-helpers";

/** Waits past Capture's one-second autosave debounce while checking no draft is stored. */
async function expectNoDraftAfterAutosaveWindow(page: Page) {
  const startedAt = Date.now();
  await expect
    .poll(
      async () => ({
        debounceElapsed: Date.now() - startedAt >= 1_500,
        drafts: await readCaptureDrafts(page)
      }),
      { message: "no Capture draft is stored after the autosave window" }
    )
    .toEqual({ debounceElapsed: true, drafts: [] });
}

test.describe("memory - Capture drafts @creation", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(isStaticE2EBuild, "Draft checks require the Vite DataFn module");
    test.skip(
      isCloudAuthModeActive(),
      "Draft recovery uses a fresh offline workspace"
    );
    await blockExternalAuthRequests(page);
    await ensureInAppOnHome(page);
  });

  test("closing an empty Capture leaves no draft after reload", async ({
    page
  }) => {
    const storedNotes = (await readNodeLabels(page)).sort();
    await openCapture(page, "ui");
    await expect(getCaptureBody(page)).toBeEmpty();
    await dismissCapture(page);
    await expectNoDraftAfterAutosaveWindow(page);
    await page.reload();
    await ensureInAppOnHome(page);
    expect(await readCaptureDrafts(page), "no draft is stored").toEqual([]);
    await openCapture(page, "ui");
    await expect(getCaptureBody(page)).toBeEmpty();
    await dismissCapture(page);
    await expectNoDraftAfterAutosaveWindow(page);
    expect(
      (await readNodeLabels(page)).sort(),
      "closing an empty Capture stores no note"
    ).toEqual(storedNotes);
  });
});
