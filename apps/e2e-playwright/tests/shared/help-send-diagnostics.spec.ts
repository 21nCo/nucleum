import { expect, test, type Page } from "@playwright/test";
import {
  ensureInAppOnHome,
  getE2EAuthMode,
  readToastNotificationContent,
  runCommand
} from "../utils/helpers";

test.skip(
  getE2EAuthMode() !== "offline",
  "The stubbed session answers require an isolated signed-out app"
);

async function stubDiagnosticReports(
  page: Page,
  getStatus: (requestCount: number) => number | Promise<number> = () => 201
) {
  const submissions: Record<string, unknown>[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: {
        "access-control-allow-origin": new URL(page.url()).origin,
        "access-control-allow-credentials": "true"
      },
      json: { ok: true, requestId: "test-session-request", data: { session: null } }
    })
  );
  await page.route("**/support/diagnostics", async (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": new URL(page.url()).origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type,x-authfn-csrf",
      "access-control-allow-methods": "POST"
    };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    submissions.push(request.postDataJSON());
    const status = await getStatus(submissions.length);
    await route.fulfill({ status, headers, json: { ok: status === 201 } });
  });
  return submissions;
}

async function openHelp(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureInAppOnHome(page);
  await page.getByTestId("app-menu-help").click();
}

async function openTroubleshoot(page: Page) {
  await page.getByText("Troubleshoot", { exact: true }).first().click();
  return page.getByTestId("troubleshoot");
}

test("Troubleshoot sends diagnostic information with a note and confirms with a toast", async ({
  page
}) => {
  test.setTimeout(90_000);
  const note = "Fake note\nfrom someone@example.test";
  const submissions = await stubDiagnosticReports(page);
  await openHelp(page);
  const troubleshoot = await openTroubleshoot(page);
  await expect(
    troubleshoot.getByText(/Your note is sent exactly as you type it/)
  ).toBeVisible();
  const field = troubleshoot.getByPlaceholder("Add a note (optional)");
  await field.fill(note);
  await troubleshoot.getByTestId("send-diagnostic-information").click();

  await readToastNotificationContent(page, {
    expectedContent: "Diagnostic information sent"
  });
  await expect(field).toHaveValue("");
  expect(submissions).toEqual([
    {
      report: expect.stringContaining("Diagnostic information ("),
      product: expect.stringMatching(/\S/),
      environment: expect.stringMatching(/\S/),
      appVersion: expect.stringMatching(/\S/),
      note
    }
  ]);
});

test("Troubleshoot keeps a submitted note when Help and the standalone window close", async ({
  page
}) => {
  test.setTimeout(90_000);
  const { promise: response, resolve: finishSend } =
    Promise.withResolvers<number>();
  const { promise: pending, resolve: markPending } =
    Promise.withResolvers<void>();
  const submissions = await stubDiagnosticReports(page, () => {
    markPending();
    return response;
  });
  const note = "Fake note\n  Keep this line as typed.";
  try {
    await openHelp(page);
    const troubleshoot = await openTroubleshoot(page);
    const field = troubleshoot.getByPlaceholder("Add a note (optional)");
    const send = troubleshoot.getByTestId("send-diagnostic-information");
    await field.fill(note);
    await send.click();
    await pending;

    await page.getByTestId("modal-help").getByTestId("modal-close").click();
    await expect(troubleshoot).toBeHidden();
    await page.getByTestId("app-menu-help").click();
    await openTroubleshoot(page);
    await expect(field).toHaveValue(note);
    await expect(send).toBeDisabled();
    await page.getByTestId("modal-help").getByTestId("modal-close").click();
    await expect(troubleshoot).toBeHidden();

    await runCommand(page, "Troubleshoot", "click");
    await expect(field).toHaveValue(note);
    await expect(send).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(troubleshoot).toBeHidden();
    await runCommand(page, "Troubleshoot", "click");
    await expect(field).toHaveValue(note);
    await expect(send).toBeDisabled();

    finishSend(403);
    await readToastNotificationContent(page, {
      expectedContent: "Unable to send diagnostic information"
    });
    await expect(field).toHaveValue(note);
    await expect(field).toBeEditable();
    await page.keyboard.press("Escape");
    await expect(troubleshoot).toBeHidden();

    await page.getByTestId("app-menu-help").click();
    await openTroubleshoot(page);
    await expect(field).toHaveValue(note);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(troubleshoot).toBeHidden();
    await openTroubleshoot(page);
    await expect(field).toHaveValue(note);
    expect(submissions).toHaveLength(1);
  } finally {
    finishSend(403);
  }
});

test("Troubleshoot keeps a pending diagnostic note across Back and allows retry after refusal", async ({
  page
}) => {
  test.setTimeout(90_000);
  const { promise: response, resolve: finishSend } =
    Promise.withResolvers<number>();
  const { promise: pending, resolve: markPending } =
    Promise.withResolvers<void>();
  const submissions = await stubDiagnosticReports(page, (requestCount) => {
    if (requestCount > 1) return 201;
    markPending();
    return response;
  });
  const note = "Fake note\n  Keep this line as typed.";
  const back = page.getByRole("button", { name: "Back", exact: true });
  try {
    await openHelp(page);
    const troubleshoot = await openTroubleshoot(page);
    const field = troubleshoot.getByPlaceholder("Add a note (optional)");
    const send = troubleshoot.getByTestId("send-diagnostic-information");
    await expect(field).toHaveJSProperty("spellcheck", false);
    await field.fill(note);
    await send.click();
    await pending;

    await back.click();
    await expect(troubleshoot).toBeHidden();
    await openTroubleshoot(page);
    await expect(field).toHaveValue(note);
    await expect(field).toBeDisabled();
    await expect(send).toBeDisabled();

    await back.click();
    await expect(troubleshoot).toBeHidden();
    finishSend(403);
    await readToastNotificationContent(page, {
      expectedContent: "Unable to send diagnostic information"
    });
    await openTroubleshoot(page);
    await expect(field).toHaveValue(note);
    await expect(field).toBeEditable();
    expect(submissions).toHaveLength(1);

    await send.click();
    await readToastNotificationContent(page, {
      expectedContent: "Diagnostic information sent"
    });
    await expect(field).toHaveValue("");
    expect(submissions.map((submission) => submission.note)).toEqual([
      note,
      note
    ]);
  } finally {
    finishSend(403);
  }
});
