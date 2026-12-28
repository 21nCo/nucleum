import { expect, test } from "../../fixtures/e2e-test";
import { ensureInAppOnHome } from "../../utils/helpers";
import { resolveRepoFsImportPath } from "../../utils/repo-fs";
import {
  addAdvancedFocusItems,
  assertFocusSessionInTimeline,
  readSessionRuntime,
  resetFocusSession,
  startAdvancedFocus
} from "../focus-test-helpers";
import {
  configureSessionComposition,
  readPersistedSession,
  reopenPersistedSession,
  setEditMode
} from "./session-test-support";

const sessionStorePath = resolveRepoFsImportPath(
  "client/features/focus/session.store.ts"
);

test("replays Done after reloading during a finished session save", async ({
  page,
  seed
}) => {
  await ensureInAppOnHome(page);
  await resetFocusSession(page);
  await setEditMode(page, false);

  const { objective } = await seed.focus.resources({
    prefix: "Reload after run-out"
  });
  const duration = 12;
  await addAdvancedFocusItems(page, [objective.label]);
  await configureSessionComposition(page, {
    type: "Total duration",
    totalDuration: duration,
    focusDuration: 8,
    breakDuration: 4,
    numberOfBreaks: 1,
    breakReminder: 0,
    breakType: "Predefined"
  });
  await startAdvancedFocus(page);
  const { currentSessionId: sessionId } = await readSessionRuntime(page);
  expect(sessionId).toBeTruthy();

  await page.evaluate(async (modulePath) => {
    const { sessionStore } = await import(modulePath);
    const write = sessionStore.finishFocus;
    sessionStore.finishFocus = async (params: unknown) => {
      await write(params);
      document.documentElement.dataset.doneLogsSaved = "true";
      await new Promise<void>(() => {});
    };
  }, sessionStorePath);

  const modal = page.locator("#SESSION_FINISHED");
  const done = modal.getByRole("button", { name: /^Done/i });
  await expect(done).toBeVisible({ timeout: 20_000 });
  await done.click();
  await expect(page.locator("html[data-done-logs-saved]")).toBeAttached();
  const firstSave = await readPersistedSession(page, sessionId!);
  expect(firstSave.logs.some((log) => log.objectiveId === objective.id)).toBe(
    true
  );

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(done).toBeVisible({ timeout: 20_000 });
  await done.click();
  await expect(modal).toBeHidden();
  await assertFocusSessionInTimeline(page, objective.label);

  await reopenPersistedSession(page, sessionId!, [objective.label]);
  const { session, logs } = await readPersistedSession(page, sessionId!);
  expect(session?.items.map(({ id }) => id)).toEqual([objective.id]);
  expect(logs.map(({ id }) => id).sort()).toEqual(
    firstSave.logs.map(({ id }) => id).sort()
  );
  expect(logs.filter((log) => log.objectiveId === objective.id)).toHaveLength(
    1
  );
  expect(
    logs.reduce((sum, log) => sum + log.focus + log.breakTime, 0)
  ).toBeCloseTo(duration, 0);
});
