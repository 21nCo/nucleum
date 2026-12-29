import type { Page } from "@playwright/test";
import { DatafnSeedTransport } from "../../fixtures/datafn-seed";
import { expect, test } from "../../fixtures/e2e-test";
import {
  requireE2EProduct,
  resolveSurfaceContract
} from "../../../config/e2e.config";
import { ensureInAppOnHome } from "../../utils/helpers";
import {
  getResourceContextMenuTrigger,
  getResourceThumbnail,
  openResourceBrowser,
  openResourceRecord
} from "../../utils/resource-matrix";

const kinds = [
  { resource: "node", surface: "library.nodes" },
  { resource: "objective", surface: "library.objectives" }
] as const;

function getMenuItem(page: Page, value: string) {
  return page
    .locator(`[data-context-menu-item-id="${value}"]`)
    .filter({ visible: true });
}

async function openItemMenu(page: Page, id: string) {
  const thumbnail = getResourceThumbnail(page, id);
  await expect(thumbnail).toBeVisible({ timeout: 20_000 });
  await thumbnail.hover();
  await getResourceContextMenuTrigger(thumbnail).click();
  await expect(getMenuItem(page, "star")).toBeVisible();
}

/** Picks a target by name in the picker and returns the results it offered. */
async function moveTo(page: Page, id: string, label: string) {
  await openItemMenu(page, id);
  await getMenuItem(page, "moveTo").click();
  await page.getByTestId("command-bar-input").fill(label);
  const target = page
    .getByTestId("link-search-result")
    .filter({ visible: true, hasText: label });
  await expect(target).toHaveCount(1);
  await target.click();
}

test.describe("move an item out of a collection @context-menu", () => {
  for (const { resource, surface } of kinds) {
    test(`moves a ${resource} to another collection`, async ({
      page,
      seed
    }, testInfo) => {
      test.setTimeout(150_000);
      const product = requireE2EProduct(testInfo.project.name);
      const sectionPath = resolveSurfaceContract(product, surface)?.librarySectionPath;
      if (!sectionPath) {
        test.skip(true, `This product has no ${resource} library`);
        return;
      }
      await ensureInAppOnHome(page);
      await expect(async () => {
        await page.goto(`${sectionPath}/all`, { waitUntil: "domcontentloaded" });
      }).toPass({ timeout: 45_000 });
      await expect(page.getByTestId("base-page-layer")).toHaveAttribute(
        "data-layout-ready", "true", { timeout: 45_000 }
      );

      const [first, second] = await seed.collections.collections(2, {
        resource,
        prefix: "E2E move"
      });
      const item =
        resource === "node"
          ? await seed.memory.node({ prefix: "E2E moved" })
          : await seed.focus.objective({ prefix: "E2E moved" });
      await new DatafnSeedTransport(page, testInfo).mutate(resource, {
        operation: "relate",
        id: item.id,
        relations: {
          collections: [{ $ref: first.id, fromResource: resource }]
        }
      });
      const thumbnail = getResourceThumbnail(page, item.id);

      await test.step("is not offered in the library", async () => {
        await openResourceBrowser(page, product, resource);
        await openItemMenu(page, item.id);
        await expect(getMenuItem(page, "moveTo")).toHaveCount(0);
        await page.keyboard.press("Escape");
      });

      await test.step("moves to the other collection", async () => {
        await openResourceRecord(page, product, "collection", {
          id: first.id
        });
        await moveTo(page, item.id, second.label);
        await expect(thumbnail).toBeHidden();
        await openResourceRecord(page, product, "collection", {
          id: second.id
        });
        await expect(thumbnail).toBeVisible({ timeout: 20_000 });
      });

      await test.step("keeps the move after reloading", async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("base-page-layer")).toHaveAttribute(
          "data-layout-ready", "true", { timeout: 30_000 }
        );
        await openResourceRecord(page, product, "collection", {
          id: second.id
        });
        await expect(thumbnail).toBeVisible({ timeout: 20_000 });
        await openResourceRecord(page, product, "collection", {
          id: first.id
        });
        await expect(thumbnail).toBeHidden();
      });
    });
  }
});
