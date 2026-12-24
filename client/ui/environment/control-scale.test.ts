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

  it.each([0, 1, 3])(
    "keeps a size already below the floor for a step of %d",
    (step) => {
      expect(stepDownSize(Size.xs, step, Size.sm)).toBe(Size.xs);
      expect(stepDownSize(Size.sm, step, Size.md)).toBe(Size.sm);
    }
  );

  it.each([Size.lg, Size.xl, Size.xxl, Size.full])(
    "keeps a smaller size when the floor is %s",
    (floor) => {
      expect(stepDownSize(Size.sm, 1, floor)).toBe(Size.sm);
      expect(stepDownSize(Size.md, 3, floor)).toBe(Size.md);
    }
  );

  it("steps the largest sizes down to the floor", () => {
    expect(stepDownSize(Size.xl, 1)).toBe(Size.lg);
    expect(stepDownSize(Size.xxl, 3, Size.xl)).toBe(Size.xl);
  });

  it("keeps sizes that cannot step down", () => {
    expect(stepDownSize(Size.xxs, 1)).toBe(Size.xxs);
    expect(stepDownSize(Size.full, 1)).toBe(Size.full);
  });
});
