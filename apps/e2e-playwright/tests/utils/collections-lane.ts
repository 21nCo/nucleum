import { expect, type Locator, type Page } from "@playwright/test";
import { expectAnyLocatorVisible } from "./locator-assertions";

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A record's collections live in the identity popover beside its top bar
 * title: the identity button opens it, it lists the collections with a remove
 * button each, and "Add to collection…" searches or creates one.
 */
function identityButton(page: Page) {
  return page.getByTestId("resource-identity").filter({ visible: true }).first();
}

function identityPopover(page: Page) {
  return page.getByTestId("resource-identity-popover").filter({ visible: true });
}

function collectionRow(page: Page, collectionName: string): Locator {
  return identityPopover(page)
    .getByTestId("resource-identity-collection")
    .filter({ hasText: new RegExp(escapeRegex(collectionName), "i") })
    .first();
}

async function openIdentityPopover(page: Page) {
  const popover = identityPopover(page);
  if ((await popover.count()) > 0) return popover;
  const button = identityButton(page);
  await expect(button).toBeVisible({ timeout: 10_000 });
  await button.click({ timeout: 5_000 });
  await expect(popover).toBeVisible({ timeout: 5_000 });
  return popover;
}

async function closeIdentityPopover(page: Page) {
  if ((await identityPopover(page).count()) === 0) return;
  await identityButton(page).click({ timeout: 5_000 });
  await expect(identityPopover(page)).toHaveCount(0, { timeout: 5_000 });
}

export async function openCollectionsLaneSearch(page: Page) {
  const popover = await openIdentityPopover(page);
  const input = popover.getByTestId("resource-identity-search");
  if ((await input.count()) === 0) {
    await popover.getByTestId("resource-identity-add").click({ timeout: 5_000 });
  }
  await expect(input).toBeVisible({ timeout: 5_000 });
  return input;
}

/**
 * Adds a collection through the identity popover: picks the existing one
 * when the search offers it, or creates it. With `existingId`, the
 * collection is one the test seeded, so it must be offered and picked.
 */
export async function addCollectionThroughCollectionsLane(
  page: Page,
  collectionName: string,
  options: { existingId?: string } = {}
) {
  const input = await openCollectionsLaneSearch(page);
  await input.fill(collectionName);

  const popover = identityPopover(page);
  const choice = popover
    .getByTestId("resource-identity-choice")
    .filter({ hasText: new RegExp(escapeRegex(collectionName), "i") })
    .first();
  const create = popover.getByTestId("resource-identity-create");
  if (options.existingId) {
    await expect(choice).toBeVisible({ timeout: 10_000 });
    await expect(create).toHaveCount(0);
    await choice.click({ timeout: 5_000 });
  } else {
    await expectAnyLocatorVisible([choice, create], {
      message: "collection search offers the collection or to create it",
      timeout: 10_000
    });
    if ((await choice.count()) > 0) {
      await choice.click({ timeout: 5_000 });
    } else {
      await create.click({ timeout: 5_000 });
    }
  }

  await expect(collectionRow(page, collectionName)).toBeVisible({
    timeout: 10_000
  });
  await closeIdentityPopover(page);
}

/**
 * Removes a collection with its remove button in the identity popover. The
 * popover has one way to remove, so both removal modes use it.
 */
export async function removeCollectionThroughCollectionsLane(
  page: Page,
  collectionName: string,
  _removalMode: "inline" | "context-menu" = "inline"
) {
  await openIdentityPopover(page);
  const row = collectionRow(page, collectionName);
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.hover();
  await identityPopover(page)
    .getByRole("button", {
      name: new RegExp(`^Remove from ${escapeRegex(collectionName)}$`, "i")
    })
    .click({ timeout: 5_000 });
  await expect(row).toBeHidden({ timeout: 10_000 });
  await closeIdentityPopover(page);
}

export async function openCollectionFromCollectionsLane(
  page: Page,
  collectionName: string
) {
  await openIdentityPopover(page);
  const row = collectionRow(page, collectionName);
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click({ timeout: 5_000 });
}

/** With `id`, the opened collection must be that record. */
export async function expectCollectionRecordOpenedFromLane(
  page: Page,
  collectionName: string,
  id?: string
) {
  const recordSurface = page.getByTestId("resource-record-surface");
  await expect(recordSurface).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(
      () => {
        const resource = new URL(page.url()).searchParams.get("page");
        if (id) return resource === id;
        return resource?.startsWith("collection:") ?? false;
      },
      {
        message: "expectCollectionRecordOpenedFromLane: toBe true",
        timeout: 10_000
      }
    )
    .toBe(true);
  await expect(
    page.getByTestId("top-bar-page-identity").getByText(collectionName).first()
  ).toBeVisible({ timeout: 15_000 });
}

export async function expectCollectionTagVisible(
  page: Page,
  collectionName: string
) {
  await openIdentityPopover(page);
  await expect(collectionRow(page, collectionName)).toBeVisible({
    timeout: 10_000
  });
  await closeIdentityPopover(page);
}

export async function expectCollectionTagAbsent(
  page: Page,
  collectionName: string
) {
  await openIdentityPopover(page);
  await expect(collectionRow(page, collectionName)).toHaveCount(0, {
    timeout: 10_000
  });
  await closeIdentityPopover(page);
}
