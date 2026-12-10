import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/e2e-test";
import { ensureInAppOnHome } from "../../utils/helpers";
import { getResourceRecordSurface } from "../../utils/resource-matrix";
import { resolveRepoFsImportPath } from "../../utils/repo-fs";
import { blockGoogleAccountsNavigation } from "../focus-test-helpers";
import { openTaskRecord } from "./task-test-helpers";

const datafnStorePath = resolveRepoFsImportPath(
  "client/datafn/datafn.store.ts"
);

type StoredTask = {
  id: string;
  objectiveId: string | null;
  completedAtUnix: number | null;
};

async function readTask(page: Page, taskId: string) {
  return page.evaluate(
    async ({ modulePath, taskId }) => {
      const { datafn } = await import(modulePath);
      const result = await datafn.task.query({ filters: { id: taskId } });
      const record = result.data?.[0];
      return record
        ? {
            id: record.id.toString(),
            objectiveId: record.objectiveId
              ? record.objectiveId.toString()
              : null,
            completedAtUnix: record.completedAtUnix ?? null
          }
        : undefined;
    },
    { modulePath: datafnStorePath, taskId }
  ) as Promise<StoredTask | undefined>;
}

/** The record page formats dates with the browser's locale, so format the expectation there too. */
async function formatRecordDate(page: Page, unixMs: number) {
  return page.evaluate(
    (value) =>
      new Date(value).toLocaleDateString(navigator.language, {
        month: "short",
        day: "2-digit",
        year: "numeric"
      }),
    unixMs
  );
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await blockGoogleAccountsNavigation(page);
  await ensureInAppOnHome(page);
});

test("task name and due date edits persist after reload @record-page", async ({
  page,
  seed
}, testInfo) => {
  const task = await seed.focus.task({ prefix: "E2E edit task" });
  await openTaskRecord(page, testInfo.project.name, task.id);
  const record = getResourceRecordSurface(page);
  const name = record.getByTestId("task-name-input");
  const renamed = `${task.label} renamed`;
  await name.fill(renamed);
  await name.press("Tab");
  await expect(name).toHaveValue(renamed);
  await expect(
    record.getByText("Task name updated", { exact: true })
  ).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(name).toHaveValue(renamed);

  const dueDate = record
    .getByText("Due date", { exact: true })
    .locator("..")
    .locator("..")
    .getByRole("button");
  await expect(dueDate).toHaveText("Set due date");
  const dueText = await page.evaluate(() =>
    new Date(2030, 0, 15).toLocaleDateString(navigator.language, {
      month: "short",
      day: "2-digit",
      year: "numeric"
    })
  );
  await dueDate.click();
  const calendar = page.locator("#date-picker-popover");
  await calendar.getByRole("spinbutton").fill("2030");
  await calendar.getByRole("spinbutton").press("Tab");
  await calendar.getByRole("button", { name: "Jan", exact: true }).click();
  await calendar.getByRole("button", { name: "15", exact: true }).click();
  await expect(calendar).toBeHidden();
  await expect(dueDate).toHaveText(dueText);
  await expect(
    record.getByText("Due date updated", { exact: true })
  ).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(name).toHaveValue(renamed);
  await expect(dueDate).toHaveText(dueText);
});

test("assigning changing and clearing a task objective persist after reload @record-page", async ({
  page,
  seed
}, testInfo) => {
  const task = await seed.focus.task({ prefix: "E2E task objective" });
  const [first, second] = await seed.focus.objectives(2, {
    prefix: "E2E task assignment"
  });
  await openTaskRecord(page, testInfo.project.name, task.id);
  const record = getResourceRecordSurface(page);
  const search = record.getByPlaceholder("Search to assign an objective");
  const assignedButton = (label: string) =>
    record.getByRole("button", { name: label, exact: true });

  const assign = async (label: string) => {
    await search.fill(label);
    await page.locator(".popover").getByText(label, { exact: true }).click();
    await expect(assignedButton(label)).toBeVisible();
    await expect(search).toBeHidden();
    await expect(
      record.getByText("Objective updated", { exact: true })
    ).toBeVisible();
  };
  const clear = async (label: string) => {
    await assignedButton(label)
      .locator("..")
      .getByRole("button")
      .last()
      .click();
    await expect(search).toBeVisible();
    await expect(assignedButton(label)).toBeHidden();
    await expect(
      record.getByText("Objective cleared", { exact: true })
    ).toBeVisible();
  };
  const expectStoredObjective = (objectiveId: string | null) =>
    expect
      .poll(async () => (await readTask(page, task.id))?.objectiveId, {
        message: `the stored task objective is ${objectiveId ?? "unset"}`
      })
      .toBe(objectiveId);

  await assign(first.label);
  await expectStoredObjective(first.id);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(assignedButton(first.label)).toBeVisible();
  await expect(search).toBeHidden();

  // Changing the objective: the picker only shows once the current one is cleared.
  await clear(first.label);
  await assign(second.label);
  await expectStoredObjective(second.id);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(assignedButton(second.label)).toBeVisible();
  await expect(assignedButton(first.label)).toBeHidden();
  await expect(search).toBeHidden();

  await clear(second.label);
  await expectStoredObjective(null);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(search).toBeVisible();
  await expect(assignedButton(second.label)).toBeHidden();
  await expectStoredObjective(null);
});

test("completing and reopening a task shows and clears its completed date after reload @record-page", async ({
  page,
  seed
}, testInfo) => {
  const task = await seed.focus.task({ prefix: "E2E task completion" });
  await openTaskRecord(page, testInfo.project.name, task.id);
  const record = getResourceRecordSurface(page);
  const checkbox = record.getByTestId(`task-checkbox:${task.id}`);
  const completedLabel = record.getByText("Completed date", { exact: true });
  const completedDate = completedLabel
    .locator("..")
    .locator("..")
    .getByRole("button");
  await expect(checkbox).toHaveAccessibleName("Mark task complete");
  await expect(completedLabel).toBeHidden();
  const beforeClick = await page.evaluate(() => Date.now());
  await checkbox.click();
  await expect(checkbox).toHaveAccessibleName("Mark task incomplete");
  await expect(completedLabel).toBeVisible();
  // The checkbox writes without awaiting, so wait for the record before reloading.
  await expect
    .poll(
      async () => (await readTask(page, task.id))?.completedAtUnix ?? null,
      {
        message: "completing a task persists its completed date"
      }
    )
    .not.toBeNull();
  const afterSave = await page.evaluate(() => Date.now());
  const completedAtUnix = (await readTask(page, task.id))!.completedAtUnix!;
  // The saved time belongs to the click, not to an older or malformed value.
  expect(completedAtUnix).toBeGreaterThanOrEqual(beforeClick);
  expect(completedAtUnix).toBeLessThanOrEqual(afterSave);
  // Expect the saved day, so a click just before midnight still matches.
  const completedText = await formatRecordDate(page, completedAtUnix);
  await expect(completedDate).toHaveText(completedText);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(checkbox).toHaveAccessibleName("Mark task incomplete");
  await expect(completedDate).toHaveText(completedText);

  await checkbox.click();
  await expect(checkbox).toHaveAccessibleName("Mark task complete");
  await expect(completedLabel).toBeHidden();
  await expect
    .poll(() => readTask(page, task.id), {
      message: "reopening a task clears its persisted completed date"
    })
    .toEqual({ id: task.id, objectiveId: null, completedAtUnix: null });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(checkbox).toHaveAccessibleName("Mark task complete");
  await expect(completedLabel).toBeHidden();
});

test("a task completed on an earlier day shows its saved completed date @record-page", async ({
  page,
  seed
}, testInfo) => {
  const task = await seed.focus.task({ prefix: "E2E earlier completion" });
  const completedAtUnix = await page.evaluate(() =>
    new Date(2029, 0, 2, 12).getTime()
  );
  // Completed tasks are hidden from the Library, so open the record first.
  await openTaskRecord(page, testInfo.project.name, task.id);
  await seed.focus.mergeResource("task", task.id, {
    isChecked: true,
    completedAtUnix
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const record = getResourceRecordSurface(page);
  const completedDate = record
    .getByText("Completed date", { exact: true })
    .locator("..")
    .locator("..")
    .getByRole("button");
  const completedText = await formatRecordDate(page, completedAtUnix);
  await expect(
    record.getByTestId(`task-checkbox:${task.id}`)
  ).toHaveAccessibleName("Mark task incomplete");
  await expect(completedDate).toHaveText(completedText);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(completedDate).toHaveText(completedText);
});
