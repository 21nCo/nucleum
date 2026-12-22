import { describe, expect, it } from "vitest";
import { RIGHT_DRAWER_CLASSES } from "./right-drawer";

const classes = (value: string) => value.split(" ");

describe("RIGHT_DRAWER_CLASSES", () => {
  it.each([
    ["normal", "w-", "right-"],
    ["2k", "2k:w-", "2k:right-"]
  ])("offsets by the drawer width in the %s layout", (_, width, offset) => {
    const drawerWidth = classes(RIGHT_DRAWER_CLASSES.panel)
      .find((name) => name.startsWith(width))!
      .slice(width.length);
    const besideOffset = classes(RIGHT_DRAWER_CLASSES.beside)
      .find((name) => name.startsWith(offset))!
      .slice(offset.length);

    expect(drawerWidth).toMatch(/^\[\d+rem\]$/);
    expect(besideOffset).toBe(drawerWidth);
  });

  it.each([
    ["framed", "w-", "app-framed:right-"],
    ["framed 2k", "2k:w-", "2k:app-framed:right-"]
  ])("adds the framed gap in the %s layout", (_, width, offset) => {
    const panel = classes(RIGHT_DRAWER_CLASSES.panel);
    const drawerWidth = panel
      .find((name) => name.startsWith(width))!
      .slice(width.length + 1, -1);
    const gap = panel
      .find((name) => name.startsWith("app-framed:right-"))!
      .slice("app-framed:right-".length + 1, -1);

    expect(classes(RIGHT_DRAWER_CLASSES.beside)).toContain(
      `${offset}[calc(${drawerWidth}+${gap})]`
    );
  });
});
