import { expect, test, type Page } from "@playwright/test";
import {
  ensureInAppOnHome,
  getE2EAuthMode,
  readToastNotificationContent
} from "../../utils/helpers";
import { openSettings } from "../../utils/settings";

/** Defers DataFn's real IndexedDB read results until the progress toast is checked. */
function holdBackupReads(page: Page) {
  return page.evaluateHandle(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { promise: held, resolve: markHeld } = Promise.withResolvers<void>();
    const stores = IDBObjectStore.prototype;
    const getAll = stores.getAll;
    stores.getAll = function (...args) {
      const request = getAll.apply(this, args);
      if (
        args.length === 0 &&
        this.transaction.mode === "readonly" &&
        this.transaction.db.name.startsWith("nucleum-datafn-")
      ) {
        request.addEventListener(
          "success",
          (event) => {
            event.stopImmediatePropagation();
            markHeld();
            void promise.then(() => request.onsuccess?.call(request, event));
          },
          { once: true }
        );
      }
      return request;
    };
    return {
      held,
      release() {
        stores.getAll = getAll;
        resolve();
      }
    };
  });
}

test.describe("settings - backup @settings", () => {
  test("Backup downloads a file and reports progress and success with toasts", async ({
    page
  }) => {
    test.setTimeout(90_000);
    const authMode = getE2EAuthMode();
    test.skip(
      authMode === "cloud-only",
      "Cloud-only mode has no local DataFn storage"
    );
    if (authMode === "cloud") {
      await page.addInitScript(() => {
        window.localStorage.setItem("datafnOfflinability", "true");
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureInAppOnHome(page);

    await openSettings(page);
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Data Settings$/i })
      .click({ timeout: 5_000 });

    const backup = page.getByRole("button", { name: /^Backup$/ });
    await expect(backup).toBeVisible();
    await expect(backup).toBeEnabled();

    const backupReads = await holdBackupReads(page);
    const download = page.waitForEvent("download");
    try {
      await backup.click();
      await backupReads.evaluate(({ held }) => held);
      await expect(
        page.getByTestId("toast-notification-content").filter({
          hasText: "Preparing backup..."
        })
      ).toBeVisible();
    } finally {
      await backupReads.evaluate(({ release }) => release());
      await backupReads.dispose();
    }
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/-backup-.*\.json$/);
    await readToastNotificationContent(page, {
      expectedContent: `Backup downloaded as ${file.suggestedFilename()}`
    });
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  });
});
