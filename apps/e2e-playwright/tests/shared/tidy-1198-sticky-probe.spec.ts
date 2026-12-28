import type { Locator, Page } from "@playwright/test";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { DatafnSeedTransport } from "../fixtures/datafn-seed";
import { expect, test } from "../fixtures/e2e-test";
import { blockExternalAuthRequests } from "../memory/memory-test-helpers";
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
  await expect(star).toContainText(starred ? /\bStarred\b/ : /\bStar\b/);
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
    port.scrollTop += rowBottom - header.getBoundingClientRect().bottom - pixels;
  }, { header: titleElement!, pixels });
  await titleElement?.dispose();
}

async function logBounds(item: Locator, title: Locator, name: string) {
  const header = await title.elementHandle();
  console.log("TIDY_GEOMETRY", name, JSON.stringify(await item.evaluate((element, header) => {
    const chain = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      const box = node.getBoundingClientRect();
      chain.push({ tag: node.tagName, cls: node.className, overflow: getComputedStyle(node).overflowY, scroll: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, top: box.top, bottom: box.bottom });
    }
    return { item: element.getBoundingClientRect().toJSON(), title: header!.getBoundingClientRect().toJSON(), chain };
  }, header)));
  await header?.dispose();
}

async function highlightAboveFold(page: Page, items: Locator, title: Locator) {
  const count = await items.count();
  const titleBottom = async () =>
    title.evaluate((element) => element.getBoundingClientRect().bottom);
  const top = (item: Locator) =>
    item.evaluate((element) => element.getBoundingClientRect().top);

  for (let index = 0; index < count; index++) {
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(index)).toHaveAttribute("data-item-highlighted", "true");
  }

  for (let index = count - 2; index >= 0; index--) {
    const item = items.nth(index);
    const underTitle = (await top(item)) < (await titleBottom());
    if (underTitle) await logBounds(item, title, "before");
    await page.keyboard.press("ArrowUp");
    if (underTitle) await logBounds(item, title, "after");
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

test.describe("letters under sticky collection titles", () => {
  test.skip(isStaticE2EBuild, "Collection fixtures require the Vite DataFn module");

  for (const grouped of [true]) {
    test(`S follows the visible highlight in a ${grouped ? "grouped board" : "single-view collection"}`, async ({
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
      await page.setViewportSize({ width: 960, height: 680 });
      await ensureInAppOnHome(page);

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

      const item = await highlightAboveFold(page, items, title);
      const star = item.locator(".text-yellow-400");
      const itemTestId = await item.getAttribute("data-testid");
      await expect(star).toHaveCount(0);
      await page.keyboard.press("s");
      await expect(star).toBeVisible();
      await expectCollectionStar(page, false);

      await showBelowTitle(item, title, 0);
      await page.keyboard.press("s");
      await expectCollectionStar(page, true);
      await expect(star).toHaveCount(1);
      await expect(item).toHaveAttribute("data-item-highlighted", "true");

      await showBelowTitle(item, title, 1);
      await page.keyboard.press("s");
      await expect(star).toHaveCount(0);
      await expectCollectionStar(page, true);

      await page.reload();
      await expectCollectionStar(page, true);
      await expect(surface.getByTestId(itemTestId!).locator(".text-yellow-400")).toHaveCount(0);
    });
  }
});
