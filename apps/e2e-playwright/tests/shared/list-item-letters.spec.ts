import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import {
  blockExternalAuthRequests,
  openNodesLibrary,
  readNodeStarred
} from "../memory/memory-test-helpers";
import { ensureInAppOnHome } from "../utils/helpers";
import { getResourceThumbnail } from "../utils/resource-matrix";

test.describe("letters on a highlighted list item", () => {
  test.skip(isStaticE2EBuild, "Note fixtures require the Vite DataFn module");

  test.beforeEach(async ({ page }) => {
    await blockExternalAuthRequests(page);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("S stars the highlighted Library note and the star survives a reload", async ({
    page,
    seed
  }, testInfo) => {
    test.skip(
      !resolveSurfaceContract(
        requireE2EProduct(testInfo.project.name),
        "library.nodes"
      ),
      "The highlighted item is a note in the Nodes library, and this product has no nodes"
    );
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    const node = await seed.memory.node({
      label: `E2E list item letters ${Date.now()}`
    });
    await openNodesLibrary(page);
    const search = page.getByTestId("search-nodes");
    await search.fill(node.label);
    await expect(page.getByTestId(/^resource-thumbnail:/)).toHaveCount(1);
    const thumbnail = getResourceThumbnail(page, node.id);
    const star = thumbnail.locator(".text-yellow-400");
    await expect(thumbnail).toBeVisible({ timeout: 15_000 });
    await expect(star).toHaveCount(0);

    await search.blur();
    await expect(async () => {
      await page.keyboard.press("ArrowDown");
      await expect(thumbnail).toHaveAttribute("data-item-highlighted", "true", {
        timeout: 500
      });
    }).toPass({ timeout: 15_000 });

    await page.keyboard.press("s");
    await expect(star).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("resource-record-surface")).toBeHidden();
    await expect
      .poll(async () => Boolean(await readNodeStarred(page, node.id)), {
        message: "S stars the highlighted note in the datafn store",
        timeout: 10_000
      })
      .toBe(true);

    await page.reload();
    await ensureInAppOnHome(page);
    await openNodesLibrary(page);
    await expect(star).toBeVisible({ timeout: 15_000 });
  });
});
