import { describe, expect, it, vi } from "vitest";

vi.mock("@nucleum/datafn/datafn.store", () => ({ datafn: {} }));

import {
  containsPattern,
  namePattern
} from "@nucleum/features/records/identity/identity-collections";

describe("containsPattern", () => {
  it("matches the name anywhere", () => {
    expect(containsPattern("Old team")).toBe("%Old team%");
  });

  it("turns LIKE wildcards and the escape character into one-character wildcards", () => {
    expect(containsPattern("50%_off\\now")).toBe("%50__off_now%");
  });

  it("matches a whole name for the exact lookup", () => {
    expect(namePattern("50%")).toBe("50_");
  });
});
