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

/** Screens that each show at least one framed switcher track (in the top bar). */
const screens = [
  { path: "/overview/dashboard", ready: "overview-tabs" },
  { path: "/calendar/classic/day", ready: "calendar-view-day" },
  { path: "/calendar/classic/month", ready: "calendar-view-month" },
  { path: "/calendar/classic/year", ready: "calendar-view-year" }
] as const;

/**
 * Rows known to mix heights in semi and rounded, by their `data-ui-row`
 * name and the control that causes it, with the follow-up that aligns
 * them. The calendar day header's date picker is 40px beside 32px arrows
 * (TIDY-970). The row is still checked when that control is absent.
 */
const knownRowExceptions = [
  { row: "calendar-header", control: '[data-ui-control="date-picker"]' }
];

/**
 * Visible switcher tracks (`data-ui-track`), how many were checked, and the
 * ones whose shade is not exactly one step above their backdrop. Shades are
 * resolved against each track's own scope, so frame-palette chrome and page
 * content are each read with their own `--colors-bgs*` values.
 */
function checkShadeSteps(page: Page) {
  return page.evaluate(() => {
    const toKey = (value: string) =>
      (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).join(" ");
    const isVisible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        !element.closest('[aria-hidden="true"]')
      );
    };
    /** Maps a background colour to its bgs index, as defined at `scope`. */
    const paletteAt = (scope: Element) => {
      const probe = document.createElement("div");
      probe.style.display = "none";
      scope.appendChild(probe);
      const shades = new Map<string, number>();
      for (let index = 1; index <= 6; index++) {
        probe.style.backgroundColor = `rgb(var(--colors-bgs${index}))`;
        const color = getComputedStyle(probe).backgroundColor;
        if (color && !shades.has(toKey(color))) shades.set(toKey(color), index);
      }
      probe.remove();
      return shades;
    };
    const shadeOf = (element: Element, shades: Map<string, number>) => {
      const color = getComputedStyle(element).backgroundColor;
      const alpha = (color.match(/[\d.]+/g) ?? [])[3];
      if (alpha !== undefined && Number(alpha) === 0) return undefined;
      return shades.get(toKey(color)) ?? -1;
    };
    const tracks = [...document.querySelectorAll("[data-ui-track]")].filter(
      isVisible
    );
    const problems: string[] = [];
    let checked = 0;
    for (const track of tracks) {
      const parent = track.parentElement;
      if (!parent) continue;
      const shades = paletteAt(parent);
      const shade = shadeOf(track, shades);
      if (shade === undefined || shade < 1) {
        problems.push(
          `track without a palette fill: "${track.textContent?.trim().slice(0, 40)}"`
        );
        continue;
      }
      let backdropElement: Element | null = parent;
      let backdrop: number | undefined;
      while (
        backdropElement &&
        (backdrop = shadeOf(backdropElement, shades)) === undefined
      ) {
        backdropElement = backdropElement.parentElement;
      }
      if (backdrop === undefined || backdrop < 1) {
        problems.push(
          `track on an unrecognised backdrop: "${track.textContent?.trim().slice(0, 40)}"`
        );
        continue;
      }
      checked += 1;
      if (shade - backdrop !== 1) {
        problems.push(
          `track bgs${shade} on bgs${backdrop}: "${track.textContent?.trim().slice(0, 40)}"`
        );
      }
    }
    return { checked, problems };
  });
}

/**
 * Rows whose controls differ in height by more than 2px. A row is the
 * closest `data-ui-row` container, otherwise the closest flex row.
 */
function findRowHeightMismatches(page: Page) {
  return page.evaluate((rowExceptions) => {
    const isVisible = (element: Element) =>
      element.getBoundingClientRect().height > 0 &&
      !element.closest('[aria-hidden="true"]');
    const controls = [
      ...document.querySelectorAll("[data-ui-control], [data-ui-track]")
    ].filter(isVisible);
    const outermost = controls.filter(
      (element) =>
        !controls.some((other) => other !== element && other.contains(element))
    );
    const rows = new Map<Element, Element[]>();
    for (const control of outermost) {
      let row: Element | null =
        control.parentElement?.closest("[data-ui-row]") ?? null;
      if (!row) {
        row = control.parentElement;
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
      }
      if (!row) continue;
      const isFramed =
        document
          .querySelector("[data-app-style]")
          ?.getAttribute("data-app-style") !== "boxed";
      const rowName = row.getAttribute("data-ui-row");
      if (
        isFramed &&
        rowExceptions.some(
          (exception) =>
            exception.row === rowName && row.querySelector(exception.control)
        )
      )
        continue;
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
            .map(
              (member, index) =>
                `${heights[index]}px "${member.textContent?.trim().slice(0, 20)}"`
            )
            .join(" | ")
        );
      }
    }
    return problems;
  }, knownRowExceptions);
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
        await expect(
          page.locator(`[data-app-style="${appStyle}"]`).first()
        ).toBeVisible({
          timeout: 20_000
        });
        await expect(page.getByTestId(screen.ready).first()).toBeVisible({
          timeout: 20_000
        });
        await expect(
          async () => {
            const shades = await checkShadeSteps(page);
            expect(shades.problems, `${screen.path}: switcher shades`).toEqual(
              []
            );
            if (appStyle !== "boxed") {
              expect(
                shades.checked,
                `${screen.path}: switcher tracks found`
              ).toBeGreaterThan(0);
            }
            expect(
              await findRowHeightMismatches(page),
              `${screen.path}: row heights`
            ).toEqual([]);
          },
          { message: `${screen.path} in ${appStyle}` }
        ).toPass({ timeout: 10_000 });
      }
    });
  }
});
