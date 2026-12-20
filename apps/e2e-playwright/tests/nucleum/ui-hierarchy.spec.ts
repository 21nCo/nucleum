import { expect, test, type Page } from "@playwright/test";
import { ensureInAppOnHome } from "../utils/helpers";
import { selectAppStyle } from "../utils/settings";

/**
 * Checks the control hierarchy rules in docs/design/ui-hierarchy.md on the
 * main Nucleum screens, in every app style:
 * 1. a framed switcher track is exactly one background shade above the
 *    surface it sits on;
 * 2. controls that share a row (buttons, switchers, selectors, date
 *    pickers) share a height.
 */

const appStyles = ["boxed", "semi", "rounded"] as const;

const screens = [
  { path: "/overview/dashboard", ready: "overview-tabs" },
  { path: "/calendar/classic/day", ready: "calendar-view-day" },
  { path: "/calendar/classic/month", ready: "calendar-view-month" },
  { path: "/calendar/classic/year", ready: "calendar-view-year" },
  { path: "/library/collection/all", ready: "search-collections" }
] as const;

/** Switcher tracks whose shade is not one step above their backdrop. */
function findShadeSteps(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("[data-app-style]") ?? document.body;
    const rootStyle = getComputedStyle(root);
    const probe = document.createElement("div");
    document.body.appendChild(probe);
    const toKey = (value: string) =>
      (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).join(" ");
    const shadeByColor = new Map<string, number>();
    for (let index = 1; index <= 6; index++) {
      const value = rootStyle.getPropertyValue(`--colors-bgs${index}`).trim();
      if (!value) continue;
      probe.style.color = `rgb(${value})`;
      shadeByColor.set(toKey(getComputedStyle(probe).color), index);
    }
    probe.remove();
    const shadeOf = (element: Element) => {
      const color = getComputedStyle(element).backgroundColor;
      const alpha = (color.match(/[\d.]+/g) ?? [])[3];
      if (alpha !== undefined && Number(alpha) === 0) return undefined;
      return shadeByColor.get(toKey(color)) ?? -1;
    };
    const tracks = [
      ...document.querySelectorAll('[data-switcher-track], [role="tablist"]')
    ].filter((track) => track.getBoundingClientRect().width > 0);
    const problems: string[] = [];
    for (const track of tracks) {
      const shade = shadeOf(track);
      if (shade === undefined || shade < 1) continue;
      let parent = track.parentElement;
      let backdrop: number | undefined;
      while (parent && (backdrop = shadeOf(parent)) === undefined) {
        parent = parent.parentElement;
      }
      if (backdrop === undefined || backdrop < 1) continue;
      if (shade - backdrop !== 1) {
        problems.push(
          `track bgs${shade} on bgs${backdrop}: "${track.textContent?.trim().slice(0, 40)}"`
        );
      }
    }
    return problems;
  });
}

/** Rows whose controls differ in height by more than 2px. */
function findRowHeightMismatches(page: Page) {
  return page.evaluate(() => {
    const controls = [
      ...document.querySelectorAll("[data-ui-control], [data-switcher-track]")
    ].filter((element) => element.getBoundingClientRect().height > 0);
    const outermost = controls.filter(
      (element) => !controls.some((other) => other !== element && other.contains(element))
    );
    const rows = new Map<Element, Element[]>();
    for (const control of outermost) {
      let row = control.parentElement;
      while (
        row &&
        !(
          getComputedStyle(row).display.includes("flex") &&
          getComputedStyle(row).flexDirection === "row" &&
          row.getBoundingClientRect().height <= 72
        )
      ) {
        row = row.parentElement;
      }
      if (!row) continue;
      rows.set(row, [...(rows.get(row) ?? []), control]);
    }
    const problems: string[] = [];
    for (const members of rows.values()) {
      if (members.length < 2) continue;
      const heights = members.map((member) =>
        Math.round(member.getBoundingClientRect().height)
      );
      if (Math.max(...heights) - Math.min(...heights) > 2) {
        problems.push(
          members
            .map((member, index) => `${heights[index]}px "${member.textContent?.trim().slice(0, 20)}"`)
            .join(" | ")
        );
      }
    }
    return problems;
  });
}

test.describe("nucleum – control hierarchy", () => {
  for (const appStyle of appStyles) {
    test(`switcher shades and row heights follow the hierarchy in ${appStyle}`, async ({
      page
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await ensureInAppOnHome(page);
      await selectAppStyle(page, appStyle);

      for (const screen of screens) {
        await page.goto(screen.path, { waitUntil: "domcontentloaded" });
        await expect(page.locator(`[data-app-style="${appStyle}"]`).first()).toBeVisible({
          timeout: 20_000
        });
        await expect(page.getByTestId(screen.ready).first()).toBeVisible({
          timeout: 20_000
        });
        await expect(
          async () => {
            expect(await findShadeSteps(page), `${screen.path}: switcher shades`).toEqual([]);
            expect(await findRowHeightMismatches(page), `${screen.path}: row heights`).toEqual([]);
          },
          { message: `${screen.path} in ${appStyle}` }
        ).toPass({ timeout: 10_000 });
      }
    });
  }
});
