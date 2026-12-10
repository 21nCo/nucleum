import type { Locator, Page } from "@playwright/test";
import {
  isE2EOfflineAuthMode,
  resolveE2EAuthMode
} from "../../config/auth-mode";
import { isStaticE2EBuild } from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import { ensureInAppOnHome, navigateToSurface } from "../utils/helpers";
import { resolveRepoFsImportPath } from "../utils/repo-fs";
import { setEditMode } from "./active-session/session-test-support";

const analyticsPath = resolveRepoFsImportPath(
  "client/features/focus/analytics/analytics.store.ts"
);
const datafnStorePath = resolveRepoFsImportPath(
  "client/datafn/datafn.store.ts"
);
const totalsTitle = "Known week totals";
const objectivesTitle = "Known week objectives";
const expectedTotals = [
  ["Focus", "1 h 15 m"],
  ["Break", "25 m"],
  ["Total", "1 h 40 m"]
] as const;

/** Returns the card whose header shows the given read-only title. */
function cardByTitle(page: Page, title: string) {
  return page
    .getByText(title, { exact: true })
    .locator("xpath=ancestor::header/..");
}

/** Returns the editable Top objectives card after checking its title. */
async function editableObjectivesCard(page: Page) {
  const header = page
    .locator("header")
    .filter({ has: page.getByPlaceholder("chart title", { exact: true }) })
    .filter({
      has: page
        .getByText("Top objectives", { exact: true })
        .filter({ visible: true })
    });
  await expect(header).toHaveCount(1);
  await expect(header.getByPlaceholder("chart title")).toHaveValue(
    objectivesTitle
  );
  return header.locator("..");
}

/** Writes an analytics config through the store and fails if DataFn rejects it. */
async function loadAnalyticsConfig(page: Page, config: unknown) {
  const result = await page.evaluate(
    async ({ modulePath, config }) => {
      const { analyticsConfigStore } = await import(modulePath);
      const outcome = await analyticsConfigStore.loader(config);
      return outcome && typeof outcome === "object" && "ok" in outcome
        ? { ok: Boolean(outcome.ok) }
        : { ok: true };
    },
    { modulePath: analyticsPath, config }
  );
  expect(result, "the analytics config write succeeds").toEqual({ ok: true });
}

/** Asserts each metric's primary value, not its previous-period comparison. */
async function expectTotals(card: Locator) {
  for (const [label, value] of expectedTotals) {
    const metric = card.getByText(label, { exact: true }).locator("..");
    const primary = metric
      .locator(":scope > div")
      .nth(1)
      .locator(":scope > div")
      .first();
    await expect(primary).toBeVisible();
    await expect(primary).toHaveText(value);
  }
}

/** Asserts the focus cell of the one row labelled with an objective. */
async function expectObjectiveFocus(
  card: Locator,
  label: string,
  value: string
) {
  const row = card.locator("[data-index]").filter({
    has: card.page().getByText(label, { exact: true })
  });
  await expect(row).toHaveCount(1);
  const focusCell = row.locator(":scope > span").nth(1);
  await expect(focusCell).toBeVisible();
  await expect(focusCell).toHaveText(value);
}

/** Reads whether the stored objectives card groups by top level objectives. */
function readStoredGrouping(page: Page) {
  return page.evaluate(async (modulePath) => {
    const { datafn } = await import(modulePath);
    const config = await datafn.kv.get("pointAnalyticsConfig");
    const days = config?.pages?.find(
      (entry: { label?: string }) => entry.label === "Days"
    );
    const card = days?.cards?.find(
      (entry: { id?: string }) => entry.id === "e2e-objectives"
    );
    return card?.isGroupByTopLevelObjectives ?? null;
  }, datafnStorePath);
}

/** Opens the Days tab of the Focus overview. */
async function openDaysTab(page: Page, projectName: string) {
  await navigateToSurface(page, "overview.focus", projectName);
  const daysTab = page.getByRole("tab", { name: "Days", exact: true });
  await daysTab.click();
  await expect(daysTab).toHaveAttribute("aria-selected", "true");
}

/** Returns the given local hour on the day that many days before the page's fixed clock. */
function localTimeDaysAgo(page: Page, days: number, hour: number) {
  return page.evaluate(
    ({ offset, hour }) => {
      const date = new Date();
      date.setDate(date.getDate() - offset);
      date.setHours(hour, 0, 0, 0);
      return date.getTime();
    },
    { offset: days, hour }
  );
}

test("known weekly logs produce exact totals and persist top-level objective rollup", async ({
  page,
  seed
}, testInfo) => {
  test.skip(
    isStaticE2EBuild,
    "Analytics fixtures require the Vite DataFn module"
  );
  test.skip(
    !isE2EOfflineAuthMode(resolveE2EAuthMode()),
    "Exact totals and analytics config changes need an isolated offline account"
  );
  const noonToday = new Date();
  noonToday.setHours(12, 0, 0, 0);
  await page.clock.setFixedTime(noonToday);
  await ensureInAppOnHome(page);
  await setEditMode(page, false);
  const parent = await seed.focus.objective({ prefix: "E2E analytics parent" });
  const child = await seed.focus.objective({
    prefix: "E2E analytics child",
    parentId: parent.id,
    parentPath: parent.id
  });
  const other = await seed.focus.objective({ prefix: "E2E analytics other" });
  const originalConfig = await page.evaluate(async (modulePath) => {
    const { analyticsConfigStore } = await import(modulePath);
    return structuredClone(analyticsConfigStore.get());
  }, analyticsPath);

  try {
    const config = structuredClone(originalConfig);
    const days = config.pages.find(
      (entry: { label?: string }) => entry.label === "Days"
    );
    if (!days) throw new Error("Default Days analytics tab is missing");
    const period = { scale: "DAYS", value: { type: "RELATIVE", param: -7 } };
    days.cards = [
      { id: "e2e-metrics", label: totalsTitle, type: "metrics", period },
      {
        id: "e2e-objectives",
        label: objectivesTitle,
        type: "top_n",
        period,
        isGroupByTopLevelObjectives: false
      }
    ];
    await loadAnalyticsConfig(page, config);

    for (const [objective, daysAgo, hour, focusSeconds, breakSeconds] of [
      [parent, 1, 12, 1200, 300],
      [child, 2, 12, 1800, 600],
      [other, 3, 12, 600, 300],
      [parent, 7, 1, 900, 300],
      [parent, 8, 22, 2700, 900]
    ] as const) {
      await seed.focus.completedSession({
        objectiveId: objective.id,
        startUnix: await localTimeDaysAgo(page, daysAgo, hour),
        focusSeconds,
        breakSeconds
      });
    }

    await openDaysTab(page, testInfo.project.name);
    const totals = cardByTitle(page, totalsTitle);
    const attribution = cardByTitle(page, objectivesTitle);
    await expectTotals(totals);
    await expectObjectiveFocus(attribution, parent.label, "35 m");
    await expectObjectiveFocus(attribution, child.label, "30 m");
    await expectObjectiveFocus(attribution, other.label, "10 m");
    await expect(attribution.locator("[data-index]")).toHaveCount(3);

    await setEditMode(page, true);
    const editableAttribution = await editableObjectivesCard(page);
    await editableAttribution
      .getByRole("button", { name: "Options", exact: true })
      .click();
    const grouping = page.getByRole("checkbox", {
      name: "Group by top level objectives"
    });
    await expect(grouping).not.toBeChecked();
    await grouping.check();
    await expect(grouping).toBeChecked();
    await page.keyboard.press("Escape");
    await expectObjectiveFocus(editableAttribution, parent.label, "1 h 5 m");
    await expectObjectiveFocus(editableAttribution, other.label, "10 m");
    await expect(
      editableAttribution.getByText(child.label, { exact: true })
    ).toHaveCount(0);
    await expect(editableAttribution.locator("[data-index]")).toHaveCount(2);
    await expect
      .poll(() => readStoredGrouping(page), {
        message: "the grouping option is saved before reloading"
      })
      .toBe(true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await ensureInAppOnHome(page);
    await openDaysTab(page, testInfo.project.name);
    await setEditMode(page, false);
    await expectObjectiveFocus(attribution, parent.label, "1 h 5 m");
    await expectObjectiveFocus(attribution, other.label, "10 m");
    await expect(
      attribution.getByText(child.label, { exact: true })
    ).toHaveCount(0);
    await expect(attribution.locator("[data-index]")).toHaveCount(2);
    await expectTotals(totals);
    await setEditMode(page, true);
    await (
      await editableObjectivesCard(page)
    )
      .getByRole("button", { name: "Options", exact: true })
      .click();
    await expect(grouping).toBeChecked();
    await page.keyboard.press("Escape");
  } finally {
    try {
      await loadAnalyticsConfig(page, originalConfig);
    } finally {
      await setEditMode(page, false);
    }
  }
});
