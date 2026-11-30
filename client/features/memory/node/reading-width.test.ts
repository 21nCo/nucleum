import { describe, expect, it } from "vitest";
import {
  ReadingWidth,
  resolveReadingWidth
} from "@nucleum/features/memory/node/reading-width";

describe("resolveReadingWidth", () => {
  it("uses the saved reading width", () => {
    expect(resolveReadingWidth({ readingWidth: "narrow" })).toBe(
      ReadingWidth.Narrow
    );
  });

  it("keeps an older full width choice as Full", () => {
    expect(resolveReadingWidth({ isWidened: true })).toBe(ReadingWidth.Full);
  });

  it("reads as Wide by default or for an unknown value", () => {
    expect(resolveReadingWidth()).toBe(ReadingWidth.Wide);
    expect(resolveReadingWidth({ readingWidth: "huge" })).toBe(
      ReadingWidth.Wide
    );
  });
});
