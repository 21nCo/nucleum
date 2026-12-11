import type { Page } from "@playwright/test";
import { expect, test, type E2ESeed } from "../../fixtures/e2e-test";
import { isStaticE2EBuild } from "../../../config/e2e.config";
import { ensureInAppOnHome } from "../../utils/helpers";
import {
  addAdvancedFocusItems,
  collectPageErrors,
  hideFocusFullscreen,
  readSessionRuntime,
  resetFocusSession,
  startAdvancedFocus,
  waitForSessionElapsed
} from "../focus-test-helpers";
import {
  configureSessionComposition,
  dismissFinishedSession,
  readPersistedSession,
  reopenPersistedSession,
  setAutoPipPreference,
  setBackgroundSound,
  setEditMode
} from "./session-test-support";

/**
 * Opens a real Document PiP window from the fullscreen player's Picture in picture control.
 * `allowTidy861` marks the known no-listener failure as expected; only the direct fullscreen case sets it.
 */
async function openRealPip(
  page: Page,
  pageErrors: string[],
  allowTidy861 = false
) {
  const fullscreen = page.locator(
    '[data-testid="overlay-layer"][data-overlay="FULL_SCREEN_FOCUS"]'
  );
  const control = fullscreen.getByRole("button").filter({
    has: page.locator('use[href*="picture-in-picture"]')
  });
  await control.hover();
  await expect(
    page.getByText("Picture in picture", { exact: true })
  ).toBeVisible();
  const playerCountBeforeClick = await page.getByTestId("focus-player").count();
  await page.evaluate(() => {
    const api = (window as any).documentPictureInPicture;
    if (api && !api.__e2eRequestWindowWrapped) {
      const requestWindow = api.requestWindow.bind(api);
      api.__e2eRequestWindowWrapped = true;
      api.requestWindow = (...args: unknown[]) => {
        (window as any).__e2eRealPipRequestWindowCalls += 1;
        return requestWindow(...args);
      };
    }
    (window as any).__e2eRealPipRequestWindowCalls = 0;
    (window as any).__e2eRealPipRequestReceived = false;
    window.addEventListener(
      "pointron:focus-player:pip-request",
      () => {
        (window as any).__e2eRealPipRequestReceived = true;
      },
      { once: true }
    );
  });
  const opened = page
    .context()
    .waitForEvent("page", { timeout: 10_000 })
    .catch(() => null);
  await control.click();
  const pip = await opened;
  let diagnostics;
  if (!pip) {
    diagnostics = {
      playerCountBeforeClick,
      ...(await page.evaluate(() => ({
        requestReceived: (window as any).__e2eRealPipRequestReceived,
        requestWindowCalls: (window as any).__e2eRealPipRequestWindowCalls,
        nativeApiAvailable:
          typeof (window as any).documentPictureInPicture?.requestWindow ===
          "function",
        nativeWindowOpen: Boolean(
          (window as any).documentPictureInPicture?.window
        ),
        playerCountAfterClick: document.querySelectorAll(
          '[data-testid="focus-player"]'
        ).length
      })))
    };
    await test.info().attach("real-pip-open-diagnostics", {
      contentType: "application/json",
      body: JSON.stringify(diagnostics)
    });
  }
  test.fail(
    allowTidy861 &&
      !pip &&
      diagnostics?.requestReceived === true &&
      diagnostics.nativeApiAvailable === true &&
      diagnostics.requestWindowCalls === 0 &&
      diagnostics.nativeWindowOpen === false &&
      diagnostics.playerCountAfterClick === 0 &&
      pageErrors.length === 0 &&
      diagnostics.playerCountBeforeClick === 0,
    "TIDY-861: without a mounted mini-player, fullscreen Picture in picture has no listener for its request, so no native PiP window opens"
  );
  expect(
    pip,
    `the user click opens a real Document PiP window: ${JSON.stringify(diagnostics)}`
  ).not.toBeNull();
  if (!pip) throw new Error("No real Document PiP window opened");
  await expect(pip.getByTestId("focus-player")).toBeVisible();
  await expect(page.getByTestId("focus-player")).toHaveCount(0);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const api = (window as any).documentPictureInPicture;
          return Boolean(
            api?.window &&
            !api.window.closed &&
            api.window.document !== document
          );
        }),
      { message: "the player is hosted by a real separate Document PiP window" }
    )
    .toBe(true);
  return pip;
}

test.beforeEach(async ({ page }) => {
  test.skip(isStaticE2EBuild, "PiP sessions require the Vite DataFn module");
  test.setTimeout(120_000);
  await ensureInAppOnHome(page);
  await resetFocusSession(page);
  await setEditMode(page, false);
  await setAutoPipPreference(page, false, { persist: false });
  await setBackgroundSound(page);
});

test.afterEach(async ({ page, context }) => {
  for (const popup of context.pages()) {
    if (popup !== page) await popup.close();
  }
  await setAutoPipPreference(page, false, { persist: false }).catch(() => null);
  await resetFocusSession(page).catch(() => null);
});

/** Starts a countup focus session on a seeded objective and returns its ids. */
async function startPipFocusSession(page: Page, seed: E2ESeed) {
  const objective = await seed.focus.objective({ prefix: "E2E real PiP" });
  await addAdvancedFocusItems(page, [objective.label]);
  await configureSessionComposition(page, {
    type: "Countup",
    totalDuration: 0,
    focusDuration: 0,
    breakDuration: 0,
    numberOfBreaks: 0,
    breakReminder: 0,
    breakType: "Reminder"
  });
  await startAdvancedFocus(page);
  await waitForSessionElapsed(page, 1);
  return {
    objective,
    sessionId: (await readSessionRuntime(page)).currentSessionId!
  };
}

test("fullscreen Picture in picture opens the player in a real Document PiP window", async ({
  page,
  seed
}) => {
  const pageErrors = collectPageErrors(page);
  const { objective } = await startPipFocusSession(page, seed);
  const pip = await openRealPip(page, pageErrors, true);
  await expect(
    pip.getByTestId("focus-player").getByText(objective.label, { exact: true })
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("mounted mini-player supports a real PiP lifecycle through fullscreen controls", async ({
  page,
  seed
}) => {
  const pageErrors = collectPageErrors(page);
  const { objective, sessionId } = await startPipFocusSession(page, seed);
  await page.getByRole("button", { name: /^Break$/ }).click();
  await expect(page.getByText("CURRENT BREAK", { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await readSessionRuntime(page)).state, {
      message: "the main-window Break control updates the active session"
    })
    .toBe(3);
  await page.getByRole("button", { name: /^Resume$/ }).click();
  await expect(page.getByRole("button", { name: /^Break$/ })).toBeVisible();
  await expect
    .poll(async () => (await readSessionRuntime(page)).state, {
      message: "the main-window Resume control updates the active session"
    })
    .toBe(1);
  await page.setViewportSize({ width: 800, height: 600 });
  await hideFocusFullscreen(page);
  const player = page.locator("#playercontainer").getByTestId("focus-player");
  await expect(
    player.getByText(objective.label, { exact: true })
  ).toBeVisible();

  await exercisePipLifecycle(
    page,
    objective,
    sessionId,
    pageErrors,
    async () => {
      await player.getByText(objective.label, { exact: true }).click();
      const pip = await openRealPip(page, pageErrors);
      await hideFocusFullscreen(page);
      return pip;
    }
  );
  expect(pageErrors).toEqual([]);
});

/** Counts started break intervals (type 0 with progress). */
function countBreaks(intervals: { type: number; progress: number }[]) {
  return intervals.filter(
    (interval) => interval.type === 0 && interval.progress > 0
  ).length;
}

/** Sums elapsed break time (duration times progress) across break intervals. */
function breakElapsed(
  intervals: { type: number; duration: number; progress: number }[]
) {
  return intervals
    .filter((interval) => interval.type === 0 && interval.progress > 0)
    .reduce((sum, interval) => sum + interval.duration * interval.progress, 0);
}

/** Collects uncaught errors from every page in the context except the main one, from now on. */
function collectPopupErrors(page: Page) {
  const errors: string[] = [];
  page.context().on("weberror", (webError) => {
    if (webError.page() !== page) errors.push(webError.error().message);
  });
  return errors;
}

/** Drives break, resume, close and finish through a real PiP window and checks persistence. */
async function exercisePipLifecycle(
  page: Page,
  objective: { id: string; label: string },
  sessionId: string,
  pageErrors: string[],
  openPip: () => Promise<Page>
) {
  const beforePip = await readSessionRuntime(page);
  const breaksBefore = countBreaks(beforePip.intervals);
  const pipErrors = collectPopupErrors(page);
  const pip = await openPip();
  const pipPlayer = pip.getByTestId("focus-player");
  await expect(
    pipPlayer.getByText(objective.label, { exact: true })
  ).toBeVisible();
  await pip.evaluate(() => {
    document.addEventListener(
      "click",
      (event) => {
        (window as any).__e2eNativePipClick = {
          isTrusted: event.isTrusted,
          breakControl: Boolean(
            (event.target as Element)
              .closest("button")
              ?.querySelector('use[href*="clock"]')
          )
        };
      },
      { capture: true, once: true }
    );
  });
  await pipPlayer
    .getByRole("button")
    .filter({
      has: pip.locator('use[href*="clock"]'),
      hasNot: pip.getByRole("button")
    })
    .click();
  try {
    await expect(
      pipPlayer.getByText("CURRENT BREAK", { exact: true })
    ).toBeVisible();
  } catch (error) {
    const runtime = await readSessionRuntime(page);
    const nativeClick = await pip.evaluate(
      () => (window as any).__e2eNativePipClick
    );
    await test.info().attach("real-pip-break-diagnostics", {
      contentType: "application/json",
      body: JSON.stringify({
        nativeClick,
        stateAfterClick: runtime.state,
        pageErrors,
        pipErrors,
        sameSession: runtime.currentSessionId === sessionId
      })
    });
    test.fail(
      runtime.state === 1 &&
        runtime.isSessionRunning === true &&
        runtime.currentSessionId === sessionId &&
        pageErrors.length === 0 &&
        pipErrors.length === 0 &&
        countBreaks(runtime.intervals) === breaksBefore &&
        nativeClick?.isTrusted === true &&
        nativeClick?.breakControl === true,
      "TIDY-862: a trusted Break click in native Document PiP does not reach the moved player's delegated Svelte handler"
    );
    throw new Error(
      `${String(error)}; native PiP click: ${JSON.stringify(nativeClick)}; session state: ${runtime.state}`
    );
  }
  await expect
    .poll(async () => (await readSessionRuntime(page)).state, {
      message: "break clicked in Document PiP updates the main session"
    })
    .toBe(3);
  await expect
    .poll(async () => (await readSessionRuntime(page)).timeElapsed, {
      message: "the real PiP break accrues time before resuming"
    })
    .toBeGreaterThanOrEqual(1);
  await pipPlayer
    .getByRole("button")
    .filter({
      has: pip.locator('use[href*="play-circle"]'),
      hasNot: pip.getByRole("button")
    })
    .click();
  await expect(
    pipPlayer.getByText(objective.label, { exact: true })
  ).toBeVisible();
  const resumed = await readSessionRuntime(page);
  expect(resumed.state).toBe(1);
  expect(
    countBreaks(resumed.intervals),
    "the PiP break is recorded as a new break interval"
  ).toBe(breaksBefore + 1);
  expect(
    resumed.breakElapsed,
    "the PiP break adds elapsed break time"
  ).toBeGreaterThan(beforePip.breakElapsed);
  expect(resumed.currentSessionId).toBe(sessionId);
  expect(resumed.currentFocusItem?.id).toBe(objective.id);
  expect(pipErrors, "no errors in the PiP window").toEqual([]);

  await pip.close();
  const restored = page.locator("#playercontainer").getByTestId("focus-player");
  await expect(restored).toHaveCount(1);
  await expect(restored).toBeAttached();
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Boolean((window as any).documentPictureInPicture.window)
        ),
      { message: "closing PiP clears the native window reference" }
    )
    .toBe(false);
  await expect(
    restored.getByText(objective.label, { exact: true })
  ).toBeVisible();
  const afterClose = await readSessionRuntime(page);
  expect(afterClose.isSessionRunning).toBe(true);
  expect(afterClose.currentSessionId).toBe(sessionId);
  expect(afterClose.state).toBe(1);
  expect(afterClose.intervals).toHaveLength(resumed.intervals.length);

  const finishingPip = await openPip();
  const closed = finishingPip.waitForEvent("close");
  await finishingPip
    .getByTestId("focus-player")
    .getByRole("button")
    .filter({
      has: finishingPip.locator('use[href*="arrow-circle-right"]'),
      hasNot: finishingPip.getByRole("button")
    })
    .click();
  await expect(
    page.getByRole("button", { name: /^Done/i }).first()
  ).toBeVisible();
  await closed;
  expect(pipErrors, "no errors in either PiP window").toEqual([]);
  await expect
    .poll(
      async () => (await readPersistedSession(page, sessionId)).session?.id,
      {
        message: "finishing from real PiP persists the same session"
      }
    )
    .toBe(sessionId);
  const persisted = await readPersistedSession(page, sessionId);
  expect(
    countBreaks(persisted.session?.blocks ?? []),
    "the saved session keeps the break taken in PiP"
  ).toBe(breaksBefore + 1);
  expect(
    breakElapsed(persisted.session?.blocks ?? []),
    "the saved break blocks include the PiP break's elapsed time"
  ).toBeGreaterThanOrEqual(resumed.breakElapsed);
  expect(persisted.session?.items.map((item) => item.id)).toEqual([
    objective.id
  ]);
  expect(
    persisted.logs.reduce((sum, log) => sum + log.focus, 0)
  ).toBeGreaterThan(0);
  expect(
    persisted.logs.reduce((sum, log) => sum + log.breakTime, 0),
    "logged break seconds cover the preflight and PiP breaks, within the log's tenth-of-a-second rounding"
  ).toBeGreaterThanOrEqual(
    resumed.breakElapsed - 0.1 * Math.max(persisted.logs.length, 1)
  );
  await dismissFinishedSession(page);
  expect((await readSessionRuntime(page)).isSessionRunning).toBe(false);
  await reopenPersistedSession(page, sessionId, [objective.label]);
  const byId = (logs: { id: string }[]) =>
    [...logs].sort((a, b) => a.id.localeCompare(b.id));
  const reopened = await readPersistedSession(page, sessionId);
  expect({ ...reopened, logs: byId(reopened.logs) }).toEqual({
    ...persisted,
    logs: byId(persisted.logs)
  });
  expect((await readSessionRuntime(page)).isSessionRunning).toBe(false);
}
