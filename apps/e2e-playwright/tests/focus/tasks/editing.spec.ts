import { isStaticE2EBuild } from "../../../config/e2e.config";
import { expect, test } from "../../fixtures/e2e-test";
import { ensureInAppOnHome } from "../../utils/helpers";
import { getResourceRecordSurface } from "../../utils/resource-matrix";
import { blockGoogleAccountsNavigation } from "../focus-test-helpers";
import {
  formatRecordDate,
  openTaskRecord,
  readTask,
  taskRecordDateField
} from "./task-test-helpers";

test.beforeEach(async ({ page }) => {
  test.skip(isStaticE2EBuild, "Task fixtures require the Vite DataFn module");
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

  const dueDate = taskRecordDateField(record, "Due date");
  await expect(dueDate).toHaveText("Set due date");
  const due = await page.evaluate(() => {
    const now = new Date();
    const month = now.getMonth() === 6 ? 7 : 6;
    const day = now.getDate() === 15 ? 16 : 15;
    return { year: now.getFullYear() + 3, month, day };
  });
  const dueText = await formatRecordDate(
    page,
    await page.evaluate((d) => new Date(d.year, d.month, d.day).getTime(), due)
  );
  await dueDate.click();
  const calendar = page.locator("#date-picker-popover");
  await calendar.getByRole("spinbutton").fill(String(due.year));
  await calendar.getByRole("spinbutton").press("Tab");
  await calendar
    .getByRole("button", { name: due.month === 6 ? "Jul" : "Aug", exact: true })
    .click();
  await calendar
    .getByRole("button", { name: String(due.day), exact: true })
    .click();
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
  const completedDate = taskRecordDateField(record, "Completed date");
  await expect(checkbox).toHaveAccessibleName("Mark task complete");
  await expect(completedLabel).toBeHidden();
  const beforeClick = await page.evaluate(() => Date.now());
  await checkbox.click();
  await expect(checkbox).toHaveAccessibleName("Mark task incomplete");
  await expect(completedLabel).toBeVisible();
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
  expect(completedAtUnix).toBeGreaterThanOrEqual(beforeClick);
  expect(completedAtUnix).toBeLessThanOrEqual(afterSave);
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

test("a task completed on the previous day shows its saved completed date @record-page", async ({
  page,
  seed
}, testInfo) => {
  const task = await seed.focus.task({ prefix: "E2E earlier completion" });
  const completedAtUnix = await page.evaluate(() => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    return yesterday.getTime();
  });
  await openTaskRecord(page, testInfo.project.name, task.id);
  await seed.focus.mergeResource("task", task.id, {
    isChecked: true,
    completedAtUnix
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const record = getResourceRecordSurface(page);
  const completedDate = taskRecordDateField(record, "Completed date");
  const completedText = await formatRecordDate(page, completedAtUnix);
  await expect(
    record.getByTestId(`task-checkbox:${task.id}`)
  ).toHaveAccessibleName("Mark task incomplete");
  await expect(completedDate).toHaveText(completedText);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(completedDate).toHaveText(completedText);
});
