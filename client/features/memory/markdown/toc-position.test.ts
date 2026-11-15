import { describe, expect, it } from "vitest";
import { resolveCurrentHeadingId } from "@nucleum/features/memory/markdown/toc-position";

const headings = [
  { id: "a", top: -400 },
  { id: "b", top: 120 },
  { id: "c", top: 600 }
];

describe("resolveCurrentHeadingId", () => {
  it("picks the last heading above the reading line", () => {
    expect(resolveCurrentHeadingId(headings, 200)).toBe("b");
  });

  it("keeps the earlier section while the next heading is still below", () => {
    expect(resolveCurrentHeadingId(headings, 100)).toBe("a");
  });

  it("has no current section before the first heading", () => {
    expect(resolveCurrentHeadingId([{ id: "a", top: 300 }], 200)).toBeUndefined();
  });
});
