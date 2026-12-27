import { render, within } from "@testing-library/svelte";
import { expect, it, vi } from "vitest";

vi.mock("./diagnostic-report", () => ({
  buildDiagnosticReport: vi.fn(),
  resolveStorageEstimate: vi.fn().mockResolvedValue(undefined)
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { success: vi.fn(), error: vi.fn() }
}));

import Troubleshoot from "./Troubleshoot.svelte";

it("explains that sending diagnostics is unavailable", () => {
  const { getByTestId } = render(Troubleshoot);
  const sendRow = getByTestId("send-diagnostic-information").parentElement!;
  const { queryByText } = within(sendRow);

  expect(
    queryByText("Sending diagnostic information is not available yet.")
  ).not.toBeNull();
  expect(queryByText("Sends the same information to the 21n team.")).toBeNull();
});
