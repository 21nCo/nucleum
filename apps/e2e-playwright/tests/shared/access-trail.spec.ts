import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { expect, test, type E2ESeed } from "../fixtures/e2e-test";
import {
  blockExternalAuthRequests,
  getLinkedNodeItem,
  openNodeRecordFromLibraryById
} from "../memory/memory-test-helpers";
import { browserShortcutModifier, ensureInAppOnHome, getE2EAuthMode } from "../utils/helpers";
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
  const pane = page.locator("[data-context-zone-pane='page']");
  const title = pane.getByPlaceholder("Node title", { exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveText(label);
  await expect(pane.locator("#mdContent").getByText(body, { exact: true })).toBeVisible();
}

/** Reopens the navigator if choosing a row or reloading closed it. */
async function openCurrentTrail(page: Page) {
  const params = new URL(page.url()).searchParams;
  if (params.get("panel") !== "navigator" && params.get("overlay") !== "navigator") {
    await page.getByTestId("navigator-pill").click();
  }
  const current = page.getByTestId("navigator-current-trail");
  await expect(current).toBeVisible();
  return current.getByTestId("navigator-trail-item");
}

/** Checks the order, nesting, and active selection of the visible trail. */
async function expectTrail(nodes: Locator, labels: string[], activeIndex: number) {
  await expect(nodes.getByRole("button")).toHaveText(labels);
  for (const [depth] of labels.entries()) {
    await expect(nodes.nth(depth)).toHaveAttribute("data-trail-depth", String(depth));
  }
  await expect(nodes.and(nodes.page().locator('[data-here="true"]'))).toHaveCount(1);
  await expect(nodes.nth(activeIndex)).toHaveAttribute("data-here", "true");
}

/** Builds the same three-record access trail for each navigation case. */
async function followLinkedRecords(page: Page, seed: E2ESeed, project: string) {
  test.skip(
    !resolveSurfaceContract(requireE2EProduct(project), "library.nodes"),
    "Requires the Nodes library to follow linked records"
  );
  test.skip(isStaticE2EBuild, "Access trail fixtures require the Vite DataFn module");
  test.skip(getE2EAuthMode() !== "offline", "The access trail requires an isolated account");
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

  return records;
}

test("linked record access trail preserves order and selection across reload", async ({
  page,
  seed
}, testInfo) => {
  const records = await followLinkedRecords(page, seed, testInfo.project.name);
  const [, b] = records;
  const nodes = await openCurrentTrail(page);
  const labels = records.map((record) => record.label);
  await expectTrail(nodes, labels, 2);
  await nodes.getByRole("button", { name: b.label, exact: true }).click();
  await expectRecord(page, b.label, "Access trail record B body");
  await expectTrail(await openCurrentTrail(page), labels, 1);

  await expect.poll(() => readStoredTrail(page), {
    message: "The stored access trail contains A, B, C with B active before reload"
  }).toEqual({ ids: records.map((record) => record.id), active: 1 });
  await page.reload();
  await expectRecord(page, b.label, "Access trail record B body");
  await expectTrail(await openCurrentTrail(page), labels, 1);
});

test("Go back follows the selected resource's parent in the access trail", async ({
  page,
  seed
}, testInfo) => {
  const records = await followLinkedRecords(page, seed, testInfo.project.name);
  const [a, b] = records;
  const nodes = await openCurrentTrail(page);
  await nodes.getByRole("button", { name: b.label, exact: true }).click();
  await expectRecord(page, b.label, "Access trail record B body");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("navigator")).toBeHidden();
  await expectRecord(page, b.label, "Access trail record B body");

  const modifier = await browserShortcutModifier(page);
  await page.keyboard.press(`${modifier}+Shift+KeyB`);
  await expectRecord(page, a.label, "Access trail record A body");
  await expectTrail(
    await openCurrentTrail(page),
    records.map((record) => record.label),
    0
  );

  const [, , c] = records;
  await nodes.getByRole("button", { name: c.label, exact: true }).click();
  await expectRecord(page, c.label, "Access trail record C body");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("navigator")).toBeHidden();
  await page.keyboard.press(`${modifier}+Shift+KeyB`);
  await expectRecord(page, b.label, "Access trail record B body");
  await expectTrail(
    await openCurrentTrail(page),
    records.map((record) => record.label),
    1
  );
});
