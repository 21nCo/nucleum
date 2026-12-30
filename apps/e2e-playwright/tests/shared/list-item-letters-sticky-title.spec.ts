import type { Locator, Page } from "@playwright/test";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { DatafnSeedTransport } from "../fixtures/datafn-seed";
import { expect, test } from "../fixtures/e2e-test";
import {
  blockExternalAuthRequests,
  readNodeStarred
} from "../memory/memory-test-helpers";
import { ensureInAppOnHome } from "../utils/helpers";
import {
  getResourceRecordContextMenuTrigger,
  openResourceRecord
} from "../utils/resource-matrix";

/** Observe the narrow collection's star without a pointerdown that clears its list highlight. */
async function expectCollectionStar(page: Page, starred: boolean) {
  const trigger = getResourceRecordContextMenuTrigger(page);
  const star = page
    .locator("[data-context-menu-item-id='star']")
    .filter({ visible: true });
  await trigger.dispatchEvent("click");
  await expect(star).toContainText(starred ? "Unstar" : "Star this resource");
  await trigger.dispatchEvent("click");
  await expect(star).toBeHidden();
}

/** Scrolls the highlighted row until the requested part extends below its title. */
async function showBelowTitle(item: Locator, title: Locator, pixels: number) {
  const titleElement = await title.elementHandle();
  await item.evaluate((row, { header, pixels }) => {
    let port = header.parentElement;
    while (port && !/auto|scroll|hidden/.test(getComputedStyle(port).overflowY)) {
      port = port.parentElement;
    }
    if (!port) throw new Error("No sticky title scrollport");
    const rowBottom = row.getBoundingClientRect().bottom;
    const titleBottom = header.getBoundingClientRect().bottom;
    const overlap = pixels === 0
      ? Math.ceil(rowBottom - titleBottom)
      : Math.round(rowBottom) - Math.round(titleBottom) - pixels;
    port.scrollTop += overlap;
  }, { header: titleElement!, pixels });
  await titleElement?.dispose();
  const exposed = await item.evaluate((row) => row.getBoundingClientRect().bottom) -
    await title.evaluate((header) => header.getBoundingClientRect().bottom);
  expect(exposed).toBeGreaterThan(pixels - 1);
  expect(exposed).toBeLessThanOrEqual(pixels === 0 ? 0 : pixels + 1);
}

async function highlightAboveFold(page: Page, items: Locator, title: Locator) {
  const count = await items.count();
  const titleBottom = async () =>
    title.evaluate((element) => element.getBoundingClientRect().bottom);
  const top = (item: Locator) =>
    item.evaluate((element) => element.getBoundingClientRect().top);

  let lastIndex = 0;
  for (let index = 0; index < count; index++) {
    const item = items.nth(index);
    const belowFold = await item.evaluate(
      (element) => element.getBoundingClientRect().top >= window.innerHeight
    );
    await page.keyboard.press("ArrowDown");
    await expect(item).toHaveAttribute("data-item-highlighted", "true");
    lastIndex = index;
    if (belowFold) break;
  }
  expect(lastIndex).toBeGreaterThan(1);
  expect(lastIndex).toBeLessThan(count - 1);

  for (let index = lastIndex - 1; index >= 0; index--) {
    const item = items.nth(index);
    const underTitle = (await top(item)) < (await titleBottom());
    await page.keyboard.press("ArrowUp");
    await expect(item).toHaveAttribute("data-item-highlighted", "true");
    if (underTitle) {
      await expect.poll(async () => (await top(item)) - (await titleBottom()), {
        message: "ArrowUp scrolls the entire highlight below the sticky title"
      }).toBeGreaterThanOrEqual(-0.5);
      return item;
    }
  }
  throw new Error("Arrow navigation never reached a row under the sticky title");
}

/** Compare the pixels with the note present and hidden, including its pointer-transparent outline. */
async function expectTitleCoversNote(title: Locator) {
  const options = { animations: "disabled", scale: "css" } as const;
  const painted = await title.screenshot(options);
  const withoutNote = await title.screenshot({
    ...options,
    style: "[data-item-highlighted] { visibility: hidden !important; }"
  });
  expect(painted.equals(withoutNote), "The note and its outline leave no pixels on the title").toBe(true);
}

/** Confirm that the exposed edge contains outline pixels. */
async function expectOutlineBelowTitle(page: Page, title: Locator) {
  const box = await title.boundingBox();
  if (!box) throw new Error("The sticky title has no visible box");
  const options = {
    animations: "disabled",
    scale: "css",
    clip: {
      x: Math.ceil(box.x),
      y: Math.floor(box.y + box.height),
      width: Math.floor(box.width) - 1,
      height: 3
    }
  } as const;
  const painted = await page.screenshot(options);
  const withoutOutline = await page.screenshot({
    ...options,
    style: "[data-item-highlighted]::after { visibility: hidden !important; }"
  });
  expect(painted.equals(withoutOutline), "The outline is painted below the title").toBe(false);
}

test.describe("letters under sticky collection titles", () => {
  test.skip(isStaticE2EBuild, "Collection fixtures require the Vite DataFn module");

  const cases = [
    { grouped: false, width: 960, theme: "light" },
    { grouped: true, width: 960, theme: "light" },
    { grouped: true, width: 960, theme: "dark" },
    { grouped: true, width: 1440, theme: "light" },
    { grouped: true, width: 1440, theme: "dark" }
  ] as const;

  for (const { grouped, width, theme } of cases) {
    test(`S follows the visible highlight in a ${grouped ? "grouped board" : "single-view collection"} (${width}px, ${theme})`, async ({
      page,
      seed
    }, testInfo) => {
      const project = testInfo.project.name;
      test.skip(
        !resolveSurfaceContract(requireE2EProduct(project), "library.nodes"),
        "This collection uses notes"
      );
      test.setTimeout(90_000);
      await blockExternalAuthRequests(page);
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 680 });
      await ensureInAppOnHome(page);
      const themeLayer = page.locator("#ntheme");
      if (theme === "dark") {
        await expect(themeLayer).toHaveClass(/\bdark\b/);
      } else {
        await expect(themeLayer).not.toHaveClass(/\bdark\b/);
      }

      const collection = await seed.collections.collection({ resource: "node" });
      const nodes = await seed.memory.nodes(24, { prefix: "Sticky title note" });
      await seed.collections.addNodes(collection.id, nodes.map(({ id }) => id));
      const transport = new DatafnSeedTransport(page, testInfo);
      if (grouped) {
        const propertyId = transport.createId("property");
        await transport.mutate("property", {
          operation: "insert",
          id: propertyId,
          record: {
            id: propertyId,
            label: "Status",
            type: "single-select",
            resource: "node",
            config: { options: [], groups: [] },
            order: 0
          }
        });
        await transport.mutate("collection", {
          operation: "relate",
          id: collection.id,
          relations: { properties: [{ $ref: propertyId, sortOrder: 0 }] }
        });
        await transport.mutate("view", {
          operation: "merge",
          id: collection.viewId,
          record: { groupBy: propertyId, arrangement: "LIST", density: 1 }
        });
      } else {
        await transport.mutate("view", {
          operation: "merge",
          id: collection.viewId,
          record: { arrangement: "LIST", density: 1 }
        });
      }

      await openResourceRecord(page, project, "collection", { id: collection.id });
      const surface = page.getByTestId("resource-record-surface");
      const title = surface.locator(grouped ? ".board-title" : ".stickyheader");
      const items = surface.getByTestId(/^resource-thumbnail:/);
      await expect(title).toBeVisible();
      await expect(items).toHaveCount(nodes.length);

      const highlighted = await highlightAboveFold(page, items, title);
      const itemId = (await highlighted.getAttribute("data-id"))!;
      const itemTestId = "resource-thumbnail:" + itemId;
      const item = surface.getByTestId(itemTestId);
      const star = item.locator(".text-yellow-400");
      await expect(star).toHaveCount(0);
      await page.keyboard.press("s");
      await expect(star).toBeVisible();
      await expectCollectionStar(page, false);
      await expect.poll(() => readNodeStarred(page, itemId), {
        message: "The highlighted note's star is stored"
      }).toBe(true);

      await showBelowTitle(item, title, 0);
      if (grouped) await expectTitleCoversNote(title);
      await page.keyboard.press("s");
      await expectCollectionStar(page, true);
      await expect(star).toHaveCount(1);
      await expect(item).toHaveAttribute("data-item-highlighted", "true");

      await showBelowTitle(item, title, 1);
      if (grouped) await expectOutlineBelowTitle(page, title);
      await page.keyboard.press("s");
      await expect(star).toHaveCount(0);
      await expectCollectionStar(page, true);
      await expect.poll(() => readNodeStarred(page, itemId), {
        message: "The partially visible note's star is removed in storage"
      }).toBe(false);

      await page.reload();
      await expectCollectionStar(page, true);
      const reopenedItem = surface.getByTestId(itemTestId);
      await expect(reopenedItem).toBeVisible();
      await expect(reopenedItem.locator(".text-yellow-400")).toHaveCount(0);
    });
  }
});
