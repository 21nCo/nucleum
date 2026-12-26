import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test, type E2ESeed } from "../fixtures/e2e-test";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { blockExternalAuthRequests } from "../memory/memory-test-helpers";
import { ensureInAppOnHome, getE2EAuthMode } from "../utils/helpers";
import { resolveRepoFsImportPath } from "../utils/repo-fs";
import {
  getResourceContextMenuTrigger,
  getResourceRecordContextMenuTrigger,
  getResourceRecordSurface,
  getResourceThumbnail,
  openResourceBrowser,
  openResourceRecord,
  type ResourceKey
} from "../utils/resource-matrix";

type LifecycleResource = ResourceKey | "space";

const seedRecord: Record<
  LifecycleResource,
  (seed: E2ESeed, label: string) => Promise<{ id: string }>
> = {
  objective: (seed, label) => seed.focus.objective({ label }),
  node: (seed, label) => seed.memory.node({ label }),
  collection: (seed, label) => seed.collections.collection({ label }),
  space: (seed, label) => seed.spaces.space(label),
  task: (seed, label) => seed.focus.task({ label })
};

const pageActions = [
  { action: "archive", reverse: "unarchive", banner: /was archived on/ },
  { action: "delete", reverse: "restore", banner: /was moved to trash on/ }
];

function skipWithoutResource(testInfo: TestInfo, resource: ResourceKey) {
  test.skip(
    !resolveSurfaceContract(
      requireE2EProduct(testInfo.project.name),
      `library.${resource}s`
    ),
    `This product has no ${resource}s`
  );
}

function menuItem(page: Page, action: string) {
  return page
    .locator(`[data-context-menu-item-id="${action}"]`)
    .filter({ visible: true })
    .first();
}

async function runMenuAction(page: Page, trigger: Locator, action: string) {
  await trigger.click();
  await menuItem(page, action).click();
}

/**
 * Format the stored date with the banner's preferences. In cloud mode a sync
 * pull can change this date between the immediate and reloaded page states.
 */
async function readStoredArchiveDate(
  page: Page,
  resource: ResourceKey,
  id: string
) {
  return page.evaluate(
    async ({ resource, id, datafnPath, preferencesPath, formattingPath }) => {
      const { datafn } = await import(datafnPath);
      const { userPreferences } = await import(preferencesPath);
      const { formatDatetime } = await import(formattingPath);
      const record = await datafn.table(resource).select(id, {
        metadata: { includeArchived: true }
      });
      if (record?.updatedAt == null) {
        throw new Error(`Missing stored archive date for ${id}`);
      }
      return formatDatetime(userPreferences.get(), new Date(record.updatedAt));
    },
    {
      resource,
      id,
      datafnPath: resolveRepoFsImportPath("client/datafn/datafn.store.ts"),
      preferencesPath: resolveRepoFsImportPath(
        "client/shared-state/preferences/user-preferences.store.ts"
      ),
      formattingPath: resolveRepoFsImportPath(
        "shared/utils/datetime/date-formatting.ts"
      )
    }
  );
}

async function openLibrary(
  page: Page,
  projectName: string,
  resource: LifecycleResource
) {
  if (resource === "space") await page.goto("/library/space/all");
  else await openResourceBrowser(page, projectName, resource);
}

test.beforeEach(async ({ page }) => {
  test.skip(
    isStaticE2EBuild,
    "Lifecycle fixtures require the Vite DataFn module"
  );
  test.setTimeout(120_000);
  await blockExternalAuthRequests(page);
  await ensureInAppOnHome(page);
});

for (const resource of ["objective", "node", "collection"] as const) {
  for (const { action, reverse, banner } of pageActions) {
    test(`${action} and ${reverse} on an open ${resource} page show at once and after a reload @record-page`, async ({
      page,
      seed
    }, testInfo) => {
      skipWithoutResource(testInfo, resource);
      const { id } = await seedRecord[resource](
        seed,
        `E2E ${action} ${resource} ${Date.now()}`
      );
      await openResourceRecord(page, testInfo.project.name, resource, { id });
      const trigger = getResourceRecordContextMenuTrigger(page);
      const status = page.getByText(banner).filter({ visible: true }).first();
      await expect(trigger).toBeVisible();
      await expect(status).toBeHidden();

      await runMenuAction(page, trigger, action);
      await expect(status).toBeVisible();
      const hasStableArchiveDate =
        action === "archive" && getE2EAuthMode() !== "cloud";
      const archiveStatusText =
        hasStableArchiveDate
          ? `This resource was archived on: ${await readStoredArchiveDate(page, resource, id)}`
          : undefined;
      if (archiveStatusText) await expect(status).toHaveText(archiveStatusText);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(status).toBeVisible({ timeout: 20_000 });
      if (archiveStatusText) await expect(status).toHaveText(archiveStatusText);

      await runMenuAction(page, trigger, reverse);
      await expect(status).toBeHidden();
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(trigger).toBeVisible({ timeout: 20_000 });
      await trigger.click();
      await expect(menuItem(page, action)).toBeVisible();
      await expect(status).toBeHidden();
    });
  }
}

for (const { action, reverse } of pageActions) {
  test(`${action} on an open space page shows at once and after a reload @record-page`, async ({
    page,
    seed
  }) => {
    const { id } = await seedRecord.space(
      seed,
      `E2E ${action} space ${Date.now()}`
    );
    await page.goto(`/calendar?page=${encodeURIComponent(id)}`);
    const trigger = page.getByTestId("space-actions-menu");
    await expect(trigger).toBeVisible({ timeout: 20_000 });

    await runMenuAction(page, trigger, action);
    await expect(menuItem(page, action)).toBeHidden();
    await expect(async () => {
      await trigger.click({ timeout: 2_000 });
      await expect(menuItem(page, reverse)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(trigger).toBeVisible({ timeout: 20_000 });
    await trigger.click();
    await expect(menuItem(page, reverse)).toBeVisible();
  });
}

test("Delete on an open task page closes it and removes the task, also after a reload @record-page", async ({
  page,
  seed
}, testInfo) => {
  skipWithoutResource(testInfo, "task");
  const kept = await seedRecord.task(seed, `E2E kept task ${Date.now()}`);
  const { id } = await seedRecord.task(seed, `E2E deleted task ${Date.now()}`);
  await openResourceRecord(page, testInfo.project.name, "task", { id });
  const surface = getResourceRecordSurface(page);

  await surface.getByRole("button", { name: /^Delete$/ }).click();
  await expect(surface).toBeHidden();
  await openLibrary(page, testInfo.project.name, "task");
  await expect(getResourceThumbnail(page, kept.id)).toBeVisible();
  await expect(getResourceThumbnail(page, id)).toBeHidden();

  await page.reload({ waitUntil: "domcontentloaded" });
  await openLibrary(page, testInfo.project.name, "task");
  await expect(getResourceThumbnail(page, kept.id)).toBeVisible();
  await expect(getResourceThumbnail(page, id)).toBeHidden();
});

for (const { resource, action } of [
  { resource: "objective", action: "archive" },
  { resource: "objective", action: "delete" },
  { resource: "node", action: "archive" },
  { resource: "node", action: "delete" },
  { resource: "collection", action: "archive" },
  { resource: "collection", action: "delete" },
  { resource: "space", action: "archive" },
  { resource: "space", action: "delete" },
  { resource: "task", action: "delete" }
] as const) {
  test(`${action} from Library removes the ${resource} at once and after a reload @context-menu`, async ({
    page,
    seed
  }, testInfo) => {
    if (resource !== "space") skipWithoutResource(testInfo, resource);
    const kept = await seedRecord[resource](
      seed,
      `E2E kept ${resource} ${Date.now()}`
    );
    const { id } = await seedRecord[resource](
      seed,
      `E2E ${action} ${resource} ${Date.now()}`
    );
    await openLibrary(page, testInfo.project.name, resource);
    const thumbnail = getResourceThumbnail(page, id);
    const keptThumbnail = getResourceThumbnail(page, kept.id);
    await expect(thumbnail).toBeVisible({ timeout: 20_000 });

    await thumbnail.hover();
    await runMenuAction(page, getResourceContextMenuTrigger(thumbnail), action);
    await expect(thumbnail).toBeHidden();
    await expect(keptThumbnail).toBeVisible();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(keptThumbnail).toBeVisible({ timeout: 20_000 });
    await expect(thumbnail).toBeHidden();
  });
}
