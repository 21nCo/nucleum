import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { openBrowserFixture } from "../../../tests/utils/browser-fixture.mjs";
import { buildShellFixture } from "./shell-fixture.mjs";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };

let browser;
let output;

before(async () => {
  output = await buildShellFixture();
  browser = await chromium.launch();
});
after(() => browser?.close());

/** Opens the fixture at `viewport` and closes the page when the test ends. */
async function open(t, viewport, query) {
  const page = await browser.newPage({ viewport });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await openBrowserFixture(page, "https://shell.test", output, query);
  return page;
}

/** Runs `change` against the fixture's overlay stores. */
const shell = (page, change) =>
  page.evaluate(`(({ fullScreen, modalEvent, player }) => { ${change} })(window.shell)`);

/**
 * Whether the element painted on top at the mini player's centre is in `selector`.
 * Hit testing skips inert elements wherever they are painted, so inert is lifted for the look.
 */
const isOnTop = (page, box, selector) =>
  page.evaluate(
    ([x, y, selector]) => {
      const inert = [...document.querySelectorAll("[inert]")];
      for (const element of inert) element.inert = false;
      const top = document.elementFromPoint(x, y);
      for (const element of inert) element.inert = true;
      return !!top?.closest(selector);
    },
    [box.x + box.width / 2, box.y + box.height / 2, selector]
  );

const focusedName = (page) =>
  page.evaluate(
    () =>
      document.activeElement.getAttribute("aria-label") ??
      document.activeElement.textContent.trim()
  );

test("the desktop mini player keeps its place among the shell's layers", async (t) => {
  const page = await open(t, DESKTOP);
  const miniPlayer = page.getByText("Fake player");
  const layer = page.locator("div.fixed", { has: page.locator(".player") });
  await shell(page, `player.showMini("fake-player")`);
  await expect(miniPlayer).toBeVisible();
  await expect(layer).toHaveCSS("z-index", "100");
  const box = await miniPlayer.boundingBox();
  const expectOnTop = (selector) =>
    expect
      .poll(() => isOnTop(page, box, selector), {
        message: `${selector} should be on top at the mini player's centre`
      })
      .toBe(true);

  await t.test("above a centred modal", async () => {
    await shell(page, `modalEvent.notify({ path: "fake-modal", isShow: true })`);
    await expect(page.getByTestId("modal-fake-modal")).toBeVisible();
    const backdrop = await page.locator("#fake-modal").boundingBox();
    assert.ok(backdrop.x <= box.x);
    assert.ok(backdrop.y <= box.y);
    assert.ok(backdrop.x + backdrop.width >= box.x + box.width);
    assert.ok(backdrop.y + backdrop.height >= box.y + box.height);
    await expectOnTop(".player");
    await miniPlayer.focus();
    await expect(miniPlayer).toBeFocused();
    await shell(page, `modalEvent.hide("fake-modal")`);
    await expect(page.getByTestId("modal-fake-modal")).toBeHidden();
  });

  await t.test("below the right drawer and inert until it closes", async () => {
    await shell(
      page,
      `modalEvent.notify({ path: "fake-drawer", isShow: true, layout: { alignment: "right" } })`
    );
    const drawer = page.getByTestId("modal-fake-drawer");
    await expect(drawer).toHaveAttribute("data-modal-placement", "right");
    await expectOnTop('[data-testid="modal-fake-drawer"]');
    assert.equal(await layer.evaluate((element) => element.inert), true);
    await miniPlayer.evaluate((element) => element.focus());
    await expect(miniPlayer).not.toBeFocused();

    await shell(page, `modalEvent.hide("fake-drawer")`);
    await expect(drawer).toBeHidden();
    await expectOnTop(".player");
    assert.equal(await layer.evaluate((element) => element.inert), false);
    await miniPlayer.focus();
    await expect(miniPlayer).toBeFocused();
  });

  await t.test("hidden below the full-screen overlay until it closes", async () => {
    await shell(page, `fullScreen.show("fake-page")`);
    await expect(page.getByTestId("overlay-layer")).toBeVisible();
    await expectOnTop('[data-testid="overlay-layer"]');
    await expect(page.locator(".player")).toHaveCSS("opacity", "0");

    await shell(page, `fullScreen.hide()`);
    await expect(page.getByTestId("overlay-layer")).toBeHidden();
    await expectOnTop(".player");
    await expect(page.locator(".player")).toHaveCSS("opacity", "1");
  });
});

for (const [size, viewport] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
  const isPhone = size === "phone";

  test(`the panel heading takes focus only for its actions (${size})`, async (t) => {
    const collapse = isPhone ? [] : ["Collapse panel"];
    const orders = {
      plain: [...collapse, "After heading"],
      info: ["About Fake panel", ...collapse, "After heading"],
      back: ["Back from Fake panel", "After heading"],
      "back-info": ["Back from Fake panel", "About Fake panel", "After heading"]
    };
    for (const [panel, order] of Object.entries(orders)) {
      const page = await open(t, viewport, `?panel=${panel}`);
      await expect(page.getByText("Fake panel")).toBeVisible();
      const focused = [];
      for (let index = 0; index < order.length; index++) {
        await page.keyboard.press("Tab");
        focused.push(await focusedName(page));
      }
      assert.deepEqual(focused, order, panel);
      assert.equal(await page.locator("button button").count(), 0);
    }
  });

  test(`Back and the help act on their own (${size})`, async (t) => {
    const page = await open(t, viewport, "?panel=back-info");
    const back = page.getByRole("button", { name: "Back from Fake panel", exact: true });
    const help = page.getByRole("button", { name: "About Fake panel", exact: true });
    const helpText = page.getByText("Fake help text.");
    const helpPopover = page.locator(".popover", { has: helpText });
    /** Playwright counts text in a transparent popover as visible, so its opacity is checked too. */
    const expectHelpShown = async () => {
      await expect(helpText).toBeVisible();
      await expect(helpPopover).toHaveCSS("opacity", "1");
    };
    const count = page.getByRole("status");

    await back.click();
    await expect(count).toHaveText("Back: 1");
    await page.keyboard.press("Enter");
    await expect(count).toHaveText("Back: 2");
    await page.keyboard.press("Space");
    await expect(count).toHaveText("Back: 3");

    await page.keyboard.press("Tab");
    await expect(help).toBeFocused();
    await expect(helpText).toBeHidden();
    await page.keyboard.press("Enter");
    await expectHelpShown();
    await expect(count).toHaveText("Back: 3");

    if (isPhone) return;
    await page.reload();
    await help.hover();
    await expectHelpShown();
    await page.mouse.move(900, 600);
    await expect(helpText).toBeHidden();
    await expect(count).toHaveText("Back: 0");
  });
}
