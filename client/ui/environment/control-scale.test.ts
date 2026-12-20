import { describe, expect, it } from "vitest";
import { Size } from "@21n/ui/elements/size.enum";
import { stepDownSize } from "./control-scale";

describe("stepDownSize", () => {
  it("keeps the size when no step is set", () => {
    expect(stepDownSize(Size.md, 0)).toBe(Size.md);
  });

  it("steps down one size per step", () => {
    expect(stepDownSize(Size.md, 1)).toBe(Size.sm);
    expect(stepDownSize(Size.lg, 2)).toBe(Size.sm);
  });

  it("counts only whole steps", () => {
    expect(stepDownSize(Size.md, 0.5)).toBe(Size.md);
    expect(stepDownSize(Size.md, 1.7)).toBe(Size.sm);
    expect(stepDownSize(Size.md, Number.NaN)).toBe(Size.md);
  });

  it("never steps below the floor", () => {
    expect(stepDownSize(Size.md, 3, Size.sm)).toBe(Size.sm);
    expect(stepDownSize(Size.sm, 1, Size.sm)).toBe(Size.sm);
  });
});
