import path from "node:path";
import { expect, test } from "../../fixtures/e2e-test";
import { DatafnSeedTransport } from "../../fixtures/datafn-seed";
import { ensureInAppOnHome } from "../../utils/helpers";
import {
  getResourceContextMenuTrigger,
  getResourceRecordContextMenuTrigger,
  getResourceThumbnail,
  getResourceThumbnailByLabel,
  openResourceBrowser,
  openResourceRecord
} from "../../utils/resource-matrix";

test("duplicates a note with independent blocks and a working shared attachment", async ({
  page,
  seed
}, testInfo) => {
  test.setTimeout(120_000);
  await ensureInAppOnHome(page);
  const source = await seed.memory.node({
    prefix: "Duplicate note",
    content: "Original paragraph"
  });
  const collection = await seed.collections.collection({
    resource: "node",
    prefix: "Duplicate notes"
  });
  await seed.collections.addNodes(collection.id, [source.id]);
  const transport = new DatafnSeedTransport(page, testInfo);
  const propertyId = transport.createId("property");
  await transport.mutate("property", {
    operation: "insert",
    id: propertyId,
    record: { label: "Copy notes mood", type: "text", isShowOnNodePage: true }
  });
  await transport.mutate("collection", {
    operation: "relate",
    id: collection.id,
    relations: { properties: [{ $ref: propertyId }] }
  });
  const imageId = transport.createId("node");
  await transport.mutate("node", {
    operation: "insert",
    id: imageId,
    record: { label: "Image only", contentType: "IMAGE" }
  });
  const duplicate = page
    .locator('[data-context-menu-item-id="duplicate"]')
    .filter({ visible: true });
  await openResourceBrowser(page, testInfo.project.name, "node");
  for (const [id, count] of [
    [imageId, 0],
    [source.id, 1]
  ] as const) {
    const thumbnail = getResourceThumbnail(page, id);
    await thumbnail.hover();
    await getResourceContextMenuTrigger(thumbnail).click();
    await expect(
      page
        .locator('[data-context-menu-item-id="star"]')
        .filter({ visible: true })
    ).toBeVisible();
    await expect(duplicate).toHaveCount(count);
    await page.keyboard.press("Escape");
  }

  await openResourceRecord(page, testInfo.project.name, "node", {
    id: source.id
  });
  const editor = page.locator('#mdContent [contenteditable]:not([contenteditable="false"])');
  await expect(editor.first()).toHaveText("Original paragraph");
  await editor.first().press("End");
  await editor.first().press("Enter");
  const attachmentEditor = editor.last();
  await attachmentEditor.pressSequentially("/image");
  const blockBrowser = page.locator(".blockbrowser");
  await expect(blockBrowser.getByText("Image", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(blockBrowser).toBeHidden();
  const originalImage = page.locator("#mdContent img").first();
  const fileInput = page.locator('#mdContent input[type="file"]').first();
  await expect(fileInput).toBeAttached();
  await fileInput.setInputFiles(
    path.resolve(__dirname, "../../../../../nucleus-git-banner.png")
  );
  await expect(originalImage).toBeVisible();
  await editor.first().fill("Just typed before copying");
  const renamed = `${source.label} renamed`;
  const title = page.locator(`[id="title-${source.id}"]`);
  await title.fill(renamed);
  const propertyInput = page.getByPlaceholder("Enter text", { exact: true });
  await propertyInput.fill("Fresh property value");
  await getResourceRecordContextMenuTrigger(page).click();
  await duplicate.click();
  await expect(page.getByText("Copy created", { exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get("page") === source.id);

  const label = `${renamed} (copy)`;
  await openResourceRecord(page, testInfo.project.name, "collection", {
    id: collection.id
  });
  await expect(getResourceThumbnailByLabel(page, label)).toBeVisible();
  await openResourceRecord(page, testInfo.project.name, "node", { label });
  await expect(editor.first()).toHaveText("Just typed before copying");
  await expect(propertyInput).toHaveValue("Fresh property value");
  await expect(originalImage).toBeVisible();
  await editor.first().fill("Only in the copy");
  await expect(editor.first()).toHaveText("Only in the copy");
  await openResourceRecord(page, testInfo.project.name, "node", {
    id: source.id
  });
  await expect(editor.first()).toHaveText("Just typed before copying");
  await editor.first().fill("Only in the original");
  await expect(editor.first()).toHaveText("Only in the original");
  await openResourceRecord(page, testInfo.project.name, "node", { label });
  await expect(editor.first()).toHaveText("Only in the copy");
  await transport.mutate("node", { operation: "delete", id: source.id });

  await page.reload({ waitUntil: "domcontentloaded" });
  await openResourceRecord(page, testInfo.project.name, "collection", {
    id: collection.id
  });
  await expect(getResourceThumbnailByLabel(page, label)).toBeVisible();
  await expect(getResourceThumbnail(page, source.id)).toHaveCount(0);
  await openResourceRecord(page, testInfo.project.name, "node", { label });
  await expect(editor.first()).toHaveText("Only in the copy");
  await expect(propertyInput).toHaveValue("Fresh property value");
  await expect(originalImage).toBeVisible();
  await expect(originalImage).toHaveJSProperty("complete", true);
  await expect(originalImage).not.toHaveJSProperty("naturalWidth", 0);
});

test("reaches the last note action when the menu is taller than the viewport", async ({
  page,
  seed
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await ensureInAppOnHome(page);
  const note = await seed.memory.node({ prefix: "Long actions menu" });
  await openResourceRecord(page, testInfo.project.name, "node", { id: note.id });

  const trigger = getResourceRecordContextMenuTrigger(page);
  const menu = page.locator("#resourcePanelContextMenu");
  const remove = menu.getByRole("button", { name: /^Delete\b/ });
  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(remove).not.toBeInViewport({ ratio: 0.98 });

  await menu.hover();
  await page.mouse.wheel(0, 1000);
  await expect(remove).toBeInViewport({ ratio: 0.98 });
  await remove.click({ trial: true });

  await page.keyboard.press("Escape");
  await trigger.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(remove).toBeFocused();
  await expect(remove).toBeInViewport({ ratio: 0.98 });
});
