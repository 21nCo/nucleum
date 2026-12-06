import { describe, expect, it } from "vitest";
import {
  resolveInterfaceBaseSize,
  resolveInterfaceRootSize,
  resolveInterfaceSizeLabel
} from "@nucleum/shared-state/preferences/interface-size";

describe("interface size", () => {
  it("keeps the old three sizes at 0, 1 and 2", () => {
    expect([0, 1, 2].map(resolveInterfaceBaseSize)).toEqual([14, 16, 18]);
  });

  it("has a size between them at half steps", () => {
    expect(resolveInterfaceBaseSize(1.5)).toBe(17);
  });

  it("clamps out of range values and falls back to the default", () => {
    expect(resolveInterfaceBaseSize(5)).toBe(18);
    expect(resolveInterfaceBaseSize(Number.NaN)).toBe(16);
  });

  it("shrinks on very small views", () => {
    expect(resolveInterfaceRootSize(1, 0.5)).toBe(14);
    expect(resolveInterfaceRootSize(1, 0.4)).toBe(13);
  });

  it("keeps the old small-view sizes for the smallest and largest", () => {
    expect([0, 1, 2].map((f) => resolveInterfaceRootSize(f, 0.5))).toEqual([
      12, 14, 16
    ]);
    expect([0, 1, 2].map((f) => resolveInterfaceRootSize(f, 0.4))).toEqual([
      12, 13, 16
    ]);
    expect(resolveInterfaceRootSize(0.5, 0.4)).toBe(12.5);
    expect(resolveInterfaceRootSize(1.5, 0.4)).toBe(14.5);
  });

  it("labels sizes from the default", () => {
    expect(resolveInterfaceSizeLabel(1)).toBe("Default");
    expect(resolveInterfaceSizeLabel(2)).toBe("Larger +2");
    expect(resolveInterfaceSizeLabel(0.5)).toBe("Smaller -1");
  });
});
