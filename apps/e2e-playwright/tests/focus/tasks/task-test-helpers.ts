import { expect, type Locator, type Page } from "@playwright/test";
import { expectAnyLocatorVisible } from "../../utils/locator-assertions";
import { openResourceRecord } from "../../utils/resource-matrix";
import { resolveRepoFsImportPath } from "../../utils/repo-fs";

const datafnStorePath = resolveRepoFsImportPath(
  "client/datafn/datafn.store.ts"
);

/** Opens a task record through the product resource contract. */
export async function openTaskRecord(
  page: Page,
  projectName: string,
  taskId: string
) {
  await openResourceRecord(page, projectName, "task", { id: taskId });
  await expect(page.getByTestId("task-name-input")).toBeVisible({
    timeout: 15_000
  });
}

/** Waits for a product-supported task record surface to become visible. */
export async function expectTaskRecordVisible(
  page: Page,
  options: { label?: string; timeout?: number } = {}
) {
  const anchors = [
    page.getByTestId("task-name-input").first(),
    page.getByRole("textbox", { name: /Task name/i }).first(),
    page.getByRole("button", { name: /Close/i }).first(),
    page.getByRole("button", { name: /Maximize|Minimize/i }).first(),
    page.locator("[data-panel-type], .border-t.border-x.border-brs3").first()
  ];
  if (options.label) {
    anchors.push(
      page.getByRole("heading", { name: options.label, exact: true }).first()
    );
  }
  await expectAnyLocatorVisible(anchors, {
    message: "task record exposes a visible semantic anchor",
    timeout: options.timeout ?? 25_000
  });
}

/** The task fields a record-page edit persists. */
export type StoredTask = {
  id: string;
  objectiveId: string | null;
  completedAtUnix: number | null;
};

/** Reads a task's persisted record from DataFn in the page, or undefined when it is missing. */
export async function readTask(
  page: Page,
  taskId: string
): Promise<StoredTask | undefined> {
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
  );
}

/**
 * Formats a date the way the task record page shows it, using the browser's
 * locale so the expectation matches on any machine.
 */
export async function formatRecordDate(page: Page, unixMs: number) {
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

/** Returns the date picker button of a labelled date field on a task record. */
export function taskRecordDateField(record: Locator, label: string) {
  return record
    .getByText(label, { exact: true })
    .locator("..")
    .locator("..")
    .getByRole("button");
}
