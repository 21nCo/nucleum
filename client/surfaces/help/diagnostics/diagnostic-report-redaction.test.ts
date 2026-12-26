import { expect, it, vi } from "vitest";

vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appStore: undefined
}));
vi.mock("@nucleum/shared-state/appearance/appearance.store", () => ({
  default: undefined
}));
vi.mock("@nucleum/client/runtime/context.store", () => ({ default: undefined }));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  nucleumDatafnStatus: undefined
}));
vi.mock("@21n/ui/environment/view.store", () => ({ default: undefined }));

import {
  sanitizeDiagnosticText,
  summarizeDiagnosticError
} from "./diagnostic-report";

it("bounds redaction on long input that has spaces", () => {
  const filler = `${"a-".repeat(490)} `;
  const input = `${filler}token="test-token" ${"word ".repeat(4_000)}`;
  const startedAt = performance.now();
  const text = sanitizeDiagnosticText(input);
  expect(performance.now() - startedAt).toBeLessThan(250);
  expect(text).toBe(`${filler}token="[redacted]"...`);
});

it("redacts supplied identifiers containing regular expression syntax", () => {
  const identifier = "guest:[test]{2}";
  expect(
    sanitizeDiagnosticText(`Opening ${identifier.toUpperCase()}`, [identifier])
  ).toBe("Opening [redacted]");
});

it("does not classify a non-string message by coercing it", () => {
  expect(summarizeDiagnosticError({ message: ["401 Unauthorized"] })).toBe(
    "unknown error"
  );
});
