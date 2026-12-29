import { beforeAll, describe, expect, it } from "vitest";
import { RIGHT_DRAWER_CLASSES } from "@21n/theme/right-drawer.js";
import { compileAppClassRules } from "../../../tests/utils/app-tailwind-css.mjs";

let rules: Awaited<ReturnType<typeof compileAppClassRules>>;

beforeAll(async () => {
  rules = await compileAppClassRules();
}, 20_000);

describe("RIGHT_DRAWER_CLASSES", () => {
  it("keeps the classes of the normal, 2k and framed layouts", () => {
    expect(RIGHT_DRAWER_CLASSES.panel.split(" ")).toEqual([
      "right-0",
      "w-[28rem]",
      "2k:w-[32rem]",
      "app-framed:right-[var(--app-shell-gap)]"
    ]);
    expect(RIGHT_DRAWER_CLASSES.beside.split(" ")).toEqual([
      "right-[28rem]",
      "2k:right-[32rem]",
      "app-framed:right-[calc(28rem+var(--app-shell-gap))]",
      "2k:app-framed:right-[calc(32rem+var(--app-shell-gap))]"
    ]);
  });

  it.each(Object.entries(RIGHT_DRAWER_CLASSES))(
    "has Tailwind generate every %s class",
    (_, classes) => {
      for (const className of classes.split(" ")) {
        expect(rules.has(className), className).toBe(true);
      }
    }
  );
});
