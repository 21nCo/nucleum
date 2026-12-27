import { expect, test } from "@playwright/test";
import {
  ensureInAppOnHome,
  readToastNotificationContent
} from "../utils/helpers";

test("Troubleshoot sends diagnostic information with a note and confirms with a toast", async ({
  page
}) => {
  test.setTimeout(90_000);
  const note = "Fake note\nfrom someone@example.test";
  const submissions: Record<string, unknown>[] = [];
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
    await route.fulfill({ status: 201, headers, json: { ok: true } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await ensureInAppOnHome(page);

  await page.getByTestId("app-menu-help").click();
  await page.getByText("Troubleshoot", { exact: true }).first().click();
  const troubleshoot = page.getByTestId("troubleshoot");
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
