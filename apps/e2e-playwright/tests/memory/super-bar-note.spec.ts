import { expect, test } from "../fixtures/e2e-test";
import { requireE2EProduct, resolveSurfaceContract } from "../../config/e2e.config";
import { browserShortcutModifier, ensureInAppOnHome } from "../utils/helpers";
import {
  blockExternalAuthRequests,
  expectNodeVisibleInLibrary,
  expectSavedNodeRecordVisible
} from "./memory-test-helpers";

test("captures a note in the super bar and keeps it in Library after reload", async ({ page }, info) => {
  const product = requireE2EProduct(info.project.name);
  test.skip(!resolveSurfaceContract(product, "library.nodes"), "Product has no Nodes library");
  await blockExternalAuthRequests(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureInAppOnHome(page);
  const originalUrl = page.url();
  const label = "Buy milk";

  await page.keyboard.press(`${await browserShortcutModifier(page)}+k`);
  const input = page.getByTestId("command-bar-input");
  await expect(input).toBeFocused();
  await input.pressSequentially(`\`${label}`);
  await expect(page.getByTestId("super-bar-mode-chip")).toHaveText("Note");
  await expect(input).toHaveValue(label);
  await input.press("Enter");

  await expect(input).toBeHidden();
  const toast = page.getByTestId("top-bar-toast-latest").filter({ hasText: "Note saved", visible: true });
  await expect(toast).toBeVisible();
  await expect(page).toHaveURL(originalUrl);
  await toast.getByRole("button", { name: "Open", exact: true }).click();
  await expectSavedNodeRecordVisible(page, label);

  await page.reload({ waitUntil: "domcontentloaded" });
  await ensureInAppOnHome(page);
  await expectNodeVisibleInLibrary(page, label);
});
