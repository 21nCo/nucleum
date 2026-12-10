import type { Locator, Page } from "@playwright/test";
import { Product } from "@nucleum/client/config/product.type";
import {
  isE2EOfflineAuthMode,
  resolveE2EAuthMode
} from "../../../config/auth-mode";
import { isStaticE2EBuild } from "../../../config/e2e.config";
import { expect, test } from "../../fixtures/e2e-test";
import { ensureInAppOnHome } from "../../utils/helpers";
import {
  getResourceRecordSurface,
  openResourceRecord
} from "../../utils/resource-matrix";
import {
  blockGoogleAccountsNavigation,
  readFocusResourceStarred
} from "../focus-test-helpers";

const viewMarkers = {
  Activity: "Focus sessions",
  Analytics: "Focus analytics"
} as const;

type ObjectiveView = keyof typeof viewMarkers;

/** Returns the objective record's view tab with the given name. */
function viewTab(page: Page, label: ObjectiveView) {
  return page
    .getByTestId("resource-context-tabs")
    .getByRole("tab", { name: label, exact: true });
}

/** Asserts that both overflowable views are back inline beside the record. */
async function expectViewsInline(page: Page) {
  for (const label of Object.keys(viewMarkers) as ObjectiveView[]) {
    await expect(viewTab(page, label)).toBeInViewport({ ratio: 1 });
  }
}

/** Asserts the record Actions button is shown and fully inside the top bar. */
async function expectActionsInline(actions: Locator) {
  await expect(actions).toBeVisible();
  await expect(actions).toBeInViewport({ ratio: 0.99 });
}

/**
 * Opens More, picks a hidden view with the mouse or the keyboard, and checks
 * the view becomes the selected tab and its panel shows.
 */
async function selectHiddenView(
  page: Page,
  record: Locator,
  label: ObjectiveView,
  input: "mouse" | "keyboard"
) {
  await expect(viewTab(page, label)).toHaveCount(0);
  const more = page.getByTestId("switcher-more");
  if (input === "mouse") {
    await more.click();
  } else {
    await more.focus();
    await page.keyboard.press("Enter");
  }
  const items = page.locator(".popover button.contextmenuitem");
  const target = items.filter({ has: page.getByText(label, { exact: true }) });
  await expect(target).toBeVisible();
  if (input === "mouse") {
    await target.click();
  } else {
    for (let step = 0; step < (await items.count()); step++) {
      await page.keyboard.press("ArrowDown");
      if (
        await target.evaluate((element) => element === document.activeElement)
      ) {
        break;
      }
    }
    await expect(target).toBeFocused();
    await page.keyboard.press("Enter");
  }
  await expect(items).toHaveCount(0);
  await expect(viewTab(page, label)).toHaveAttribute("aria-selected", "true");
  await expect(
    record.getByText(viewMarkers[label], { exact: true })
  ).toBeVisible();
}

test("Pointron objective views that overflow into More open from mouse and keyboard while record actions stay inline", async ({
  page,
  seed
}, testInfo) => {
  test.skip(
    testInfo.project.name !== Product.POINTRON,
    "Nucleum moves objective record actions into More; shared/context-overflow.spec.ts covers it"
  );
  test.skip(
    isStaticE2EBuild,
    "Objective fixtures require the Vite DataFn module"
  );
  test.skip(
    !isE2EOfflineAuthMode(resolveE2EAuthMode()),
    "Starring a seeded objective needs an isolated offline account"
  );
  test.setTimeout(120_000);
  await blockGoogleAccountsNavigation(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureInAppOnHome(page);
  const objective = await seed.focus.objective({
    prefix: "E2E objective overflow"
  });
  await openResourceRecord(page, testInfo.project.name, "objective", objective);
  const record = getResourceRecordSurface(page);
  const title = page.getByTestId("objective-context-title");
  const more = page.getByTestId("switcher-more");
  const actions = page
    .getByTestId("resource-context-tabs")
    .getByTestId("resource-record-context-menu");
  await expect(title).toHaveText(objective.label);
  await expect(more).toHaveCount(0);
  await expect(actions).toBeVisible();
  await expectViewsInline(page);

  await page.setViewportSize({ width: 990, height: 900 });
  await expect(more).toBeVisible();
  await expectActionsInline(actions);
  await selectHiddenView(page, record, "Activity", "mouse");
  await expectActionsInline(actions);
  await selectHiddenView(page, record, "Analytics", "keyboard");
  await expectActionsInline(actions);

  const star = page.locator(".popover [data-context-menu-item-id='star']");
  await actions.click();
  await expect(star).toBeVisible();
  await expect(star).toContainText("Star this resource");
  await star.click();
  await expect(star).toHaveCount(0);
  await actions.click();
  await expect(star).toBeVisible();
  await expect(star).toContainText("Unstar");
  await page.keyboard.press("Escape");
  await expect(star).toHaveCount(0);
  await expect
    .poll(() => readFocusResourceStarred(page, "objective", objective.id), {
      message: "the star is saved before reloading"
    })
    .toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(more).toHaveCount(0);
  await expect(actions).toBeVisible();
  await expectViewsInline(page);
  await expect(viewTab(page, "Analytics")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(title).toHaveText(objective.label);

  await page.reload({ waitUntil: "domcontentloaded" });
  await ensureInAppOnHome(page);
  await openResourceRecord(page, testInfo.project.name, "objective", objective);
  await expect(title).toHaveText(objective.label);
  await actions.click();
  await expect(star).toBeVisible();
  await expect(star).toContainText("Unstar");
});
