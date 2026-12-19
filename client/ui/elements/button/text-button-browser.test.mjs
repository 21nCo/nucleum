import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { expect } from "@playwright/test";
import { buildTextButtonFixtures } from "./tests/text-button-fixture.mjs";

const fixtureUrl = "https://text-button.test";

/** Serve the production output inside the browser without a network listener. */
async function loadFixture(page, output) {
  const byPath = new Map(output.map((item) => [`/${item.fileName}`, item]));
  await page.route(`${fixtureUrl}/**`, async (route) => {
    const item = byPath.get(new URL(route.request().url()).pathname);
    if (!item) return route.abort();
    const contentType = item.type === "chunk" ? "text/javascript" : "text/html";
    await route.fulfill({ contentType, body: item.type === "chunk" ? item.code : item.source });
  });
  await page.goto(`${fixtureUrl}/index.html`);
}

/** Read rendered geometry and the colors that make the text and focus ring visible. */
function appearance(button) {
  return button.evaluate((element) => {
    const { width, height } = element.getBoundingClientRect();
    const { backgroundColor, color, outlineColor, outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(element);
    return { width, height, backgroundColor, color, outlineColor, outlineStyle, outlineWidth, outlineOffset };
  });
}

test("the text button matches the native control in Chromium", async (t) => {
  const fixtures = await buildTextButtonFixtures();
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [360, 1280]) {
    await t.test(`${width}px viewport`, async () => {
      const styles = {};
      for (const [variant, output] of Object.entries(fixtures)) {
        const page = await browser.newPage({ viewport: { width, height: 720 } });
        try {
          await loadFixture(page, output);
          const button = page.getByRole("button", { name: "Sign in", exact: true });
          const disabled = page.getByRole("button", { name: "Signing in", exact: true });
          const result = page.getByRole("status");
          await expect(button).toBeVisible();
          await expect(disabled).toBeDisabled();
          const idle = await appearance(button);

          await page.keyboard.press("Tab");
          await expect(button).toBeFocused();
          const focused = await appearance(button);
          assert.equal(focused.outlineStyle, "solid");
          assert.equal(focused.outlineWidth, "2px");
          assert.notEqual(idle.outlineStyle, focused.outlineStyle);

          await page.keyboard.press("Enter");
          await expect(result).toHaveText("Activations: 1");
          await page.keyboard.press("Space");
          await expect(result).toHaveText("Activations: 2");
          await button.click();
          await expect(result).toHaveText("Activations: 3");

          await page.keyboard.press("Tab");
          await expect(page.getByRole("link", { name: "Result" })).toBeFocused();
          const { x, y, width, height } = await disabled.boundingBox();
          await page.mouse.click(x + width / 2, y + height / 2);
          await expect(disabled).not.toBeFocused();
          await expect(result).toHaveText("Activations: 3");
          styles[variant] = { idle, focused };
        } finally {
          await page.close();
        }
      }
      assert.deepEqual(styles.kit, styles.native);
      t.diagnostic(`${width}px: ${JSON.stringify(styles.kit)}`);
    });
  }
});
