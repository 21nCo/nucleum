import { expect, test, type Page } from "@playwright/test";
import {
  ensureInAppOnHome,
  getE2EAuthMode,
  readToastNotificationContent
} from "../../utils/helpers";
import { openSettings } from "../../utils/settings";

/** Holds file queue requests until the progress toast has been checked. */
function holdFileQueueRequests(page: Page) {
  return page.evaluateHandle(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const locks = navigator.locks;
    const request = locks.request;
    locks.request = new Proxy(request, {
      async apply(target, receiver, args) {
        if (args[0].startsWith("nucleum-file-queue-replay:")) await promise;
        return Reflect.apply(target, receiver, args);
      }
    });
    return () => {
      locks.request = request;
      resolve();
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

    const releaseFileQueue = await holdFileQueueRequests(page);
    const download = page.waitForEvent("download");
    try {
      await backup.click();
      await expect(
        page.getByTestId("toast-notification-content").filter({
          hasText: "Preparing backup..."
        })
      ).toBeVisible();
    } finally {
      await releaseFileQueue.evaluate((release) => release());
      await releaseFileQueue.dispose();
    }
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/-backup-.*\.json$/);
    await readToastNotificationContent(page, {
      expectedContent: `Backup downloaded as ${file.suggestedFilename()}`
    });
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  });
});
