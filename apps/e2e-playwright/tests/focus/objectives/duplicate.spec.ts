import { expect, test } from "../../fixtures/e2e-test";
import { DatafnSeedTransport } from "../../fixtures/datafn-seed";
import { ensureInAppOnHome } from "../../utils/helpers";
import {
  getResourceContextMenuTrigger,
  getResourceRecordContextMenuTrigger,
  getResourceRecordSurface,
  getResourceThumbnail,
  getResourceThumbnailByLabel,
  openResourceBrowser,
  openResourceRecord
} from "../../utils/resource-matrix";

test("duplicates an objective without its tasks or sub objectives", async ({
  page,
  seed
}, testInfo) => {
  test.setTimeout(100_000);
  await ensureInAppOnHome(page);
  const source = await seed.focus.objective({
    prefix: "Duplicate objective",
    description: "Plan the next milestone",
    status: "IN_PROGRESS",
    isPinnedForQuickFocus: true
  });
  const child = await seed.focus.objective({
    prefix: "Original sub objective",
    parentId: source.id,
    parentPath: source.id
  });
  const task = await seed.focus.task({
    prefix: "Original task",
    objectiveId: source.id
  });
  const collection = await seed.collections.collection({
    prefix: "Duplicated objectives",
    resource: "objective"
  });
  const transport = new DatafnSeedTransport(page, testInfo);
  await transport.mutate("objective", {
    operation: "relate",
    id: source.id,
    relations: {
      collections: [{ $ref: collection.id, fromResource: "objective" }]
    }
  });
  const duplicate = page
    .locator('[data-context-menu-item-id="duplicate"]')
    .filter({ visible: true });
  await openResourceBrowser(page, testInfo.project.name, "objective");
  const thumbnail = getResourceThumbnail(page, source.id);
  await thumbnail.hover();
  await getResourceContextMenuTrigger(thumbnail).click();
  await expect(duplicate).toBeVisible();
  await page.keyboard.press("Escape");

  await openResourceRecord(page, testInfo.project.name, "objective", {
    id: source.id
  });
  await getResourceRecordContextMenuTrigger(page).click();
  await duplicate.click();
  await expect(page.getByText("Copy created", { exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get("page") === source.id);

  const label = `${source.label} (copy)`;
  await openResourceRecord(page, testInfo.project.name, "collection", {
    id: collection.id
  });
  await expect(getResourceThumbnailByLabel(page, label)).toBeVisible();
  const record = getResourceRecordSurface(page);
  await openResourceRecord(page, testInfo.project.name, "objective", { label });
  await expect(
    record.getByText("Plan the next milestone", { exact: true })
  ).toBeVisible();
  await expect(record.getByText(child.label, { exact: true })).toHaveCount(0);
  await expect(record.getByText(task.label, { exact: true })).toHaveCount(0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await openResourceRecord(page, testInfo.project.name, "objective", { label });
  await expect(
    record.getByText("Plan the next milestone", { exact: true })
  ).toBeVisible();
  await openResourceRecord(page, testInfo.project.name, "collection", {
    id: collection.id
  });
  await expect(getResourceThumbnailByLabel(page, label)).toBeVisible();
});
