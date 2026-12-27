import { randomUUID } from "node:crypto";
import { isStaticE2EBuild } from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import { blockExternalAuthRequests } from "../memory/memory-test-helpers";
import {
  browserShortcutModifier,
  ensureInAppOnHome,
  getE2EAuthMode
} from "../utils/helpers";
import {
  openResourceRecord,
  requireResourceBrowseContract
} from "../utils/resource-matrix";

test("Edit mode shortcut renames a collection and saves from the focused editor", async ({
  page,
  seed
}, testInfo) => {
  const project = testInfo.project.name;
  test.skip(
    !requireResourceBrowseContract(
      project,
      "collection"
    ).recordActionIds.includes("edit"),
    "Collection record editing is not part of this product contract"
  );
  test.skip(
    isStaticE2EBuild,
    "Collection fixtures require the Vite DataFn module"
  );
  test.skip(
    getE2EAuthMode() !== "offline",
    "Uses an isolated offline collection"
  );
  test.setTimeout(120_000);
  await blockExternalAuthRequests(page);
  await page.clock.install();
  await ensureInAppOnHome(page);

  const { id, label } = await seed.collections.collection({
    label: `Shortcut collection ${randomUUID().slice(0, 8)}`
  });
  await openResourceRecord(page, project, "collection", { id });
  const surface = page.getByTestId("resource-record-surface");
  await expect(surface).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enter edit mode", exact: true })
  ).toBeVisible();

  const modifier = await browserShortcutModifier(page);
  const toggleEdit = `${modifier}+KeyE`;
  const editor = surface.getByPlaceholder("Collection title", { exact: true });
  await expect(editor).toBeHidden();
  await page.keyboard.press(toggleEdit);
  await expect(editor).toHaveValue(label);

  const renamed = `${label} renamed`;
  const now = await page.evaluate(() => Date.now());
  await page.clock.setFixedTime(now);
  await page.clock.pauseAt(now);
  await page.clock.setSystemTime(now);
  await editor.fill(renamed);
  await expect(editor).toBeFocused();
  await page.keyboard.press(toggleEdit);
  await expect(editor).toBeHidden();
  await page.clock.resume();
  const savedTitle = page.getByRole("button", {
    name: `Rename: ${renamed}`,
    exact: true
  });
  await expect(savedTitle).toBeVisible();
  await page.reload();
  await expect(savedTitle).toBeVisible();
});
