import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import {
  blockExternalAuthRequests,
  getLinkedNodeItem,
  openNodeRecordFromLibraryById
} from "../memory/memory-test-helpers";
import { ensureInAppOnHome } from "../utils/helpers";
import { expectAnyLocatorVisible } from "../utils/locator-assertions";
import { resolveRepoFsImportPath } from "../utils/repo-fs";

/** Reads durable trail identity and selection without relying on shell state. */
async function readStoredTrail(page: Page) {
  return page.evaluate(async (modulePath) => {
    const { datafn } = await import(modulePath);
    const stored = await datafn.kv.get("accessTrails");
    if (!stored) return undefined;
    const current = stored.current;
    return current ? {
      ids: current.nodes.map((node: { id: string }) => node.id),
      active: current.active
    } : null;
  }, resolveRepoFsImportPath("client/datafn/datafn.store.ts"));
}

/** Opens the visible Links control across the supported record layouts. */
async function openLinks(page: Page) {
  const control = await expectAnyLocatorVisible([
    page.getByRole("tab", { name: "Links", exact: true }),
    page.getByRole("button", { name: "Links", exact: true })
  ]);
  await control.click();
}

/** Verifies the record identity and its unique visible body after navigation. */
async function expectRecord(page: Page, label: string, body: string) {
  const title = page.locator("[data-context-zone-pane='page']").getByPlaceholder("Node title", { exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveText(label);
  await expect(page.locator("#mdContent")).toContainText(body);
}

/** Checks the order, nesting, and active selection of the visible trail. */
async function expectTrail(nodes: Locator, labels: string[], activeIndex: number) {
  await expect(nodes.getByRole("button")).toHaveText(labels);
  for (const [depth] of labels.entries()) {
    await expect(nodes.nth(depth)).toHaveAttribute("data-trail-depth", String(depth));
  }
  await expect(nodes.nth(activeIndex)).toHaveAttribute("data-here", "true");
}

test("linked record access trail preserves order and selection across reload", async ({
  page,
  seed
}, testInfo) => {
  test.skip(
    !resolveSurfaceContract(requireE2EProduct(testInfo.project.name), "library.nodes"),
    "Requires the Nodes library to follow linked records"
  );
  test.skip(isStaticE2EBuild, "Access trail fixtures require the Vite DataFn module");
  test.setTimeout(120_000);
  await blockExternalAuthRequests(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await ensureInAppOnHome(page);
  const term = `trail${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const records = await Promise.all(
    ["A", "B", "C"].map((name) => seed.memory.node({
      label: `${term} ${name}`,
      content: `Access trail record ${name} body`
    }))
  );
  const [a, b, c] = records;
  await seed.memory.linkNodes([
    { from: a.id, to: b.id },
    { from: b.id, to: c.id }
  ]);

  await openNodeRecordFromLibraryById(page, a.id);
  await expectRecord(page, a.label, "Access trail record A body");
  for (const [record, name] of [[b, "B"], [c, "C"]] as const) {
    await openLinks(page);
    const link = getLinkedNodeItem(page, record.label);
    await expect(link).toBeVisible();
    await link.click();
    await expectRecord(page, record.label, `Access trail record ${name} body`);
  }

  await page.getByTestId("navigator-pill").click();
  const current = page.getByTestId("navigator-current-trail");
  const nodes = current.getByTestId("navigator-trail-item");
  const labels = records.map((record) => record.label);
  await expectTrail(nodes, labels, 2);
  await nodes.getByRole("button", { name: b.label, exact: true }).click();
  await expectRecord(page, b.label, "Access trail record B body");
  await expect(nodes.nth(1)).toHaveAttribute("data-here", "true");

  await expect.poll(() => readStoredTrail(page), {
    message: "The stored access trail contains A, B, C with B active before reload"
  }).toEqual({ ids: records.map((record) => record.id), active: 1 });
  await page.reload();
  await expectRecord(page, b.label, "Access trail record B body");
  await expectTrail(nodes, labels, 1);
});
