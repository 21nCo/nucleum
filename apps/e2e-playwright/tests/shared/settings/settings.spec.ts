import { test, expect } from "@playwright/test";
import { ModifierKey } from "@21n/ui/elements/keyboard/keyboard.type";
import { Action } from "@nucleum/client/config/action.enum";
import { Product } from "@nucleum/client/config/product.type";
import { test as seededTest } from "../../fixtures/e2e-test";
import {
  browserShortcutModifier,
  ensureInAppOnHome,
  expectCurrentSurfaceVisible,
  runCommand
} from "../../utils/helpers";
import { expectAnyLocatorVisible } from "../../utils/locator-assertions";
import {
  ensureOfflineSessionId,
  resolveRepoFsImportPath
} from "../../utils/repo-fs";
import { openResourceRecord } from "../../utils/resource-matrix";
import {
  assertSearchOrCommandBarInputVisible,
  assertSettingsShellVisible,
  openSettings
} from "../../utils/settings";
import {
  listEnabledSettingsPanels,
  openDeclaredSettingsPanel
} from "../../utils/settings-contracts";

const offlineTest = test.extend({
  storageState: { cookies: [], origins: [] }
});

const offlineSeededTest = seededTest.extend({
  storageState: { cookies: [], origins: [] }
});

function isNucleumProject(projectName: string) {
  return projectName === Product.NUCLEUM;
}

function isMemorySettingsProject(projectName: string) {
  return isNucleumProject(projectName) || projectName === Product.MEMOTRON;
}

function isFocusProject(projectName: string) {
  return isNucleumProject(projectName) || projectName === Product.POINTRON;
}

async function expectLibrarySurfaceVisible(
  page: import("@playwright/test").Page,
  timeout: number
) {
  await expectAnyLocatorVisible(
    [
      page.getByRole("button", { name: /^Objectives(\s+\d+)?$/i }).first(),
      page.getByText(/Library/i).first()
    ],
    {
      message: "library shortcut opens a visible library surface",
      timeout
    }
  );
}

/** Verifies that the Calendar chord opens Calendar from a different page. */
async function expectCalendarChordOpensFromLibrary(
  page: import("@playwright/test").Page
) {
  await runCommand(page, "Library", "click");
  await expectCurrentSurfaceVisible(page, "library");
  const calendar = page.getByTestId(/^calendar-layout-(classic|bird)$/);
  await expect(calendar).toBeHidden();
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  await expect(calendar).toBeVisible();
}

/** Starts an offline session in the test's own context and opens Calendar. */
async function openCalendarOffline(page: import("@playwright/test").Page) {
  await page.addInitScript(ensureOfflineSessionId);
  await expect(async () => {
    await page.goto("/calendar", { waitUntil: "domcontentloaded" });
  }).toPass({ intervals: [250, 500, 1_000], timeout: 30_000 });
  await expect(
    page.getByTestId(/^calendar-layout-(classic|bird)$/)
  ).toBeVisible({ timeout: 45_000 });
}

async function closeSettings(page: import("@playwright/test").Page) {
  await page.getByTestId("modal-close").click({ timeout: 5_000 });
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 5_000 });
}

test.describe("settings - open, close, navigate (shared) @settings @smoke", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => {
      const reqUrl = route.request().url();
      if (/accounts\.google\.com/i.test(reqUrl)) route.abort();
      else route.continue();
    });
  });

  test("open Settings and assert modal visible", async ({ page }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    await openSettings(page);
    await assertSettingsShellVisible(page);
  });

  test("close Settings via Close button (X), then assert modal hidden", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);

    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });

    await page.getByTestId("modal-close").click({ timeout: 5_000 });
    await expect(page.getByTestId("modal-close")).toBeHidden({
      timeout: 5_000
    });
  });

  test("close Settings via Escape key, then assert modal hidden", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);

    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });

    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 5_000 });
  });

  test("navigate through all visible settings sidebar sections (smoke)", async ({
    page
  }, testInfo) => {
    test.skip(
      !isNucleumProject(testInfo.project.name),
      "Shared settings-sidebar smoke flow is not part of this product contract"
    );
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    await openSettings(page);
    await assertSettingsShellVisible(page);

    const declaredPanels = listEnabledSettingsPanels(testInfo.project.name);
    expect(declaredPanels.length).toBeGreaterThan(0);

    const toClick = Math.min(declaredPanels.length, 3);
    const started = Date.now();
    for (let i = 0; i < toClick; i += 1) {
      if (Date.now() - started > 75_000) break;
      await openDeclaredSettingsPanel(
        page,
        testInfo.project.name,
        declaredPanels[i].key
      );
    }
  });
});

test.describe("settings - Interface and keyboard shortcuts (comprehensive) @settings", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => {
      const reqUrl = route.request().url();
      if (/accounts\.google\.com/i.test(reqUrl)) route.abort();
      else route.continue();
    });
  });

  /**
   * Selects Appearance in the Settings sidebar, which closes Settings and opens
   * the Appearance drawer, and waits for its Interface panel. Returns the drawer.
   */
  async function openInterfaceSettings(page: import("@playwright/test").Page) {
    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Appearance$/i })
      .click({ timeout: 5_000 });
    const drawer = page.getByTestId("modal-appearance-settings");
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    const panel = drawer.getByTestId("appearance-interface-settings");
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await panel.scrollIntoViewIfNeeded();
    return drawer;
  }

  /** Closes the Appearance drawer through its close button. */
  async function closeAppearanceDrawer(
    drawer: import("@playwright/test").Locator
  ) {
    await drawer.getByTestId("modal-close").click({ timeout: 5_000 });
    await expect(drawer).toBeHidden({ timeout: 5_000 });
  }

  /** Switches the open Settings modal to Keyboard shortcuts and waits for its panel. */
  async function showKeyboardShortcutsPanel(
    page: import("@playwright/test").Page
  ) {
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Keyboard shortcuts$/i })
      .click({ noWaitAfter: true, timeout: 5_000 });
    const panel = page.getByTestId("keyboard-shortcut-settings");
    await expect(panel).toBeVisible({ timeout: 10_000 });
    return panel;
  }

  async function openShortcutSettings(page: import("@playwright/test").Page) {
    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    const panel = await showKeyboardShortcutsPanel(page);
    await panel.scrollIntoViewIfNeeded();
  }

  async function openKeyboardShortcuts(page: import("@playwright/test").Page) {
    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Keyboard shortcuts$/i })
      .click({ timeout: 5_000 });
  }

  async function assertKeyboardShortcutsContentVisible(
    page: import("@playwright/test").Page
  ) {
    await expect(
      page.getByText("Keyboard shortcuts", { exact: true }).first()
    ).toBeVisible({
      timeout: 8_000
    });
    await expect(
      page.getByText("Command bar", { exact: true }).first()
    ).toBeVisible({
      timeout: 8_000
    });
    await expect(
      page.getByText("Edit mode", { exact: true }).first()
    ).toBeVisible({
      timeout: 8_000
    });
    await expect(page.getByText("Search", { exact: true }).first()).toBeVisible(
      {
        timeout: 8_000
      }
    );
    await expect(
      page.getByText("Go back", { exact: true }).first()
    ).toBeVisible({
      timeout: 8_000
    });
    await expect(
      page.getByText("Go forward", { exact: true }).first()
    ).toBeVisible({
      timeout: 8_000
    });
    await expect(
      page.getByRole("button", { name: /^See hot keys$/i }).first()
    ).toBeVisible({ timeout: 8_000 });
    await expect(
      page.getByRole("button", { name: /^See markdown shortcuts$/i }).first()
    ).toBeVisible({ timeout: 8_000 });
  }

  async function openAppearance(page: import("@playwright/test").Page) {
    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Appearance$/i })
      .click({ timeout: 5_000 });
    await expect(
      page.getByText("Sync theme with system", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
  }

  test("Appearance: select each light color scheme and verify appearance changes", async ({
    page
  }) => {
    test.setTimeout(120_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    await expect(
      page.getByText("Sync theme with system", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });

    const lightPicker = page
      .getByTestId("color-scheme-section")
      .getByTestId("color-scheme-family-picker");
    await expect(lightPicker).toBeVisible({ timeout: 10_000 });

    const lightThemes = [
      { name: "Blue", id: "colorscheme:clean_tidyblue_light" },
      { name: "Red", id: "colorscheme:clean_tidyred_light" },
      { name: "Mono", id: "colorscheme:clean_tidymono_light" },
      { name: "Iris", id: "colorscheme:clean_tidyiris_light" },
      { name: "Violet", id: "colorscheme:clean_tidyviolet_light" },
      { name: "Pink", id: "colorscheme:clean_tidypink_light" },
      { name: "Orange", id: "colorscheme:clean_tidyorange_light" },
      { name: "Solarized", id: "colorscheme:clean_solarized_light" }
    ];

    await lightPicker.click({ timeout: 5_000 });
    for (const theme of lightThemes) {
      await page
        .getByRole("option", { name: theme.name, exact: true })
        .first()
        .click({ timeout: 5_000 });
      await expect(lightPicker).toContainText(theme.name, { timeout: 5_000 });
      await expect(
        lightPicker.locator(`[data-scheme-swatch="${theme.id}"]`)
      ).toBeVisible({ timeout: 5_000 });
    }

    await page
      .getByRole("option", { name: "Blue", exact: true })
      .first()
      .click({ timeout: 5_000 });
    await expect(lightPicker).toContainText("Blue", { timeout: 5_000 });
    await expect(
      page.getByRole("option", { name: "Blue", exact: true }).first()
    ).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");

    await closeSettings(page);
    await openAppearance(page);
    await expect(
      page
        .getByTestId("color-scheme-section")
        .locator('[data-scheme-swatch="colorscheme:clean_tidyblue_light"]')
        .first()
    ).toBeVisible({ timeout: 5_000 });
  });

  /**
   * The Appearance mode controls: the "Different settings for dark mode"
   * switch, the Light mode and Dark mode tabs it shows, and the colour scheme
   * pickers for one or both modes.
   */
  function getAppearanceModeControls(page: import("@playwright/test").Page) {
    const section = page.getByTestId("appearance-mode-section");
    return {
      section,
      perModeSwitch: section
        .getByTestId("toggle-per-mode-appearance")
        .getByRole("checkbox", {
          name: "Different settings for dark mode",
          exact: true
        }),
      lightTab: section.getByRole("tab", { name: "Light mode" }),
      darkTab: section.getByRole("tab", { name: "Dark mode" }),
      familyPicker: section.getByTestId("color-scheme-family-picker"),
      lightPicker: section.getByTestId("color-scheme-light-picker"),
      darkPicker: section.getByTestId("color-scheme-dark-picker")
    };
  }

  test("Appearance: applying a profile with a mixed scheme pair shows separate light and dark pickers", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    const {
      perModeSwitch,
      lightTab,
      darkTab,
      familyPicker,
      lightPicker,
      darkPicker
    } = getAppearanceModeControls(page);
    const list = page.getByTestId("color-scheme-family-list");

    await perModeSwitch.setChecked(true);
    await lightTab.click({ timeout: 5_000 });
    await lightPicker.click({ timeout: 5_000 });
    await page
      .getByRole("option", { name: "Red", exact: true })
      .first()
      .click({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden({ timeout: 5_000 });
    await darkTab.click({ timeout: 5_000 });
    await darkPicker.click({ timeout: 5_000 });
    await page
      .getByRole("option", { name: "Blue", exact: true })
      .first()
      .click({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden({ timeout: 5_000 });
    await expect(
      darkPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyblue_dark"]'
      )
    ).toBeVisible({ timeout: 5_000 });
    await lightTab.click({ timeout: 5_000 });
    await expect(
      lightPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyred_light"]'
      )
    ).toBeVisible({ timeout: 5_000 });

    const profiles = page.getByTestId("appearance-profiles");
    const name = `E2E mixed schemes ${Date.now()}`;
    await profiles.getByTestId("appearance-profile-save-new").click();
    await page.getByTestId("appearance-profile-name").fill(name);
    await page.getByTestId("appearance-profile-name").press("Enter");
    const chip = profiles
      .getByTestId("appearance-profile-option")
      .filter({ hasText: name });
    await expect(chip).toHaveAttribute("aria-pressed", "true");

    await perModeSwitch.setChecked(false);
    await expect(familyPicker).toContainText("Red", { timeout: 5_000 });
    await expect(lightPicker).toBeHidden();
    await expect(lightTab).toBeHidden();
    await expect(
      profiles.getByTestId("appearance-profile-modified")
    ).toBeVisible({ timeout: 5_000 });

    await chip.click({ timeout: 5_000 });
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(
      profiles.getByTestId("appearance-profile-modified")
    ).toBeHidden({ timeout: 5_000 });
    await expect(familyPicker).toBeHidden();
    await expect(perModeSwitch).toBeChecked();
    await lightTab.click({ timeout: 5_000 });
    await expect(
      lightPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyred_light"]'
      )
    ).toBeVisible({ timeout: 5_000 });
    await darkTab.click({ timeout: 5_000 });
    await expect(
      darkPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyblue_dark"]'
      )
    ).toBeVisible({ timeout: 5_000 });

    await closeSettings(page);
    await openAppearance(page);
    await expect(familyPicker).toBeHidden();
    await expect(perModeSwitch).toBeChecked();
    await lightTab.click({ timeout: 5_000 });
    await expect(
      lightPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyred_light"]'
      )
    ).toBeVisible({ timeout: 5_000 });
    await darkTab.click({ timeout: 5_000 });
    await expect(
      darkPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyblue_dark"]'
      )
    ).toBeVisible({ timeout: 5_000 });

    await profiles
      .locator("[data-profile-id]")
      .filter({ hasText: name })
      .locator("..")
      .getByTestId("appearance-profile-menu")
      .click();
    await page.locator('[data-context-menu-item-id="delete"]').click();
    await expect(chip).toHaveCount(0);
    await perModeSwitch.setChecked(false);
    await expect(familyPicker).toBeVisible({ timeout: 5_000 });
  });

  test("Appearance: separate light and dark pickers search by the scheme name they show", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    const {
      perModeSwitch,
      lightTab,
      darkTab,
      familyPicker,
      lightPicker,
      darkPicker
    } = getAppearanceModeControls(page);
    const list = page.getByTestId("color-scheme-family-list");
    const search = list.getByTestId("color-scheme-search");
    const options = list.getByTestId("color-scheme-family-option");

    await perModeSwitch.setChecked(true);
    await lightTab.click({ timeout: 5_000 });
    await expect(lightPicker).toBeVisible({ timeout: 10_000 });

    await lightPicker.click({ timeout: 5_000 });
    await search.fill("default");
    await expect(list).toContainText("No colour schemes found");
    await search.fill("blue");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Blue");
    await options.first().click({ timeout: 5_000 });
    await expect(
      lightPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyblue_light"]'
      )
    ).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden({ timeout: 5_000 });

    await darkTab.click({ timeout: 5_000 });
    await darkPicker.click({ timeout: 5_000 });
    await search.fill("oxide");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Oxide");
    await options.first().click({ timeout: 5_000 });
    await expect(
      darkPicker.locator(
        '[data-scheme-swatch="colorscheme:clean_tidyoxide_dark"]'
      )
    ).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden({ timeout: 5_000 });

    await perModeSwitch.setChecked(false);
    await expect(familyPicker).toContainText("Default", { timeout: 5_000 });
  });

  test("Appearance: Escape closes only the colour scheme list, and keyboard picks keep it open", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    const drawer = page.getByTestId("modal-appearance-settings");
    const { section, perModeSwitch, lightTab, darkTab } =
      getAppearanceModeControls(page);
    const list = page.getByTestId("color-scheme-family-list");
    const search = list.getByTestId("color-scheme-search");
    const name = /^Colour scheme /;
    const modes = [
      { isPerMode: false, tab: undefined },
      { isPerMode: true, tab: lightTab },
      { isPerMode: true, tab: darkTab }
    ];

    for (const { isPerMode, tab } of modes) {
      await perModeSwitch.setChecked(isPerMode);
      if (tab) await tab.click({ timeout: 5_000 });
      const picker = section.getByRole("button", { name });
      await expect(picker).toBeVisible({ timeout: 5_000 });
      await expect(picker).toHaveAttribute("aria-expanded", "false");

      await picker.focus();
      await page.keyboard.press("Enter");
      await expect(list).toBeVisible({ timeout: 5_000 });
      await expect(picker).toHaveAttribute("aria-expanded", "true");
      await expect(search).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden({ timeout: 5_000 });
      await expect(drawer).toBeVisible();
      await expect(picker).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(list).toBeVisible({ timeout: 5_000 });
      await list.getByTestId("color-scheme-family-option").first().focus();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden({ timeout: 5_000 });
      await expect(drawer).toBeVisible();
      await expect(picker).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(list).toBeVisible({ timeout: 5_000 });
      const red = list.getByRole("option", { name: "Red", exact: true });
      await red.focus();
      await page.keyboard.press("Enter");
      await expect(red).toHaveAttribute("aria-selected", "true");
      await expect(list).toBeVisible();
      const pickedRed = section.getByRole("button", {
        name: /^Colour scheme Red$/
      });
      await expect(pickedRed).toBeVisible({ timeout: 5_000 });
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden({ timeout: 5_000 });
      await expect(pickedRed).toBeFocused();
      await expect(drawer).toBeVisible();
    }
  });

  test("Appearance: arrow keys move through the filtered colour scheme list", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    const drawer = page.getByTestId("modal-appearance-settings");
    const { section, perModeSwitch, lightTab, darkTab } =
      getAppearanceModeControls(page);
    const list = page.getByTestId("color-scheme-family-list");
    const search = list.getByTestId("color-scheme-search");
    const options = list.getByRole("option");
    const name = /^Colour scheme /;
    const modes = [
      { isPerMode: false, tab: undefined },
      { isPerMode: true, tab: lightTab },
      { isPerMode: true, tab: darkTab }
    ];

    for (const { isPerMode, tab } of modes) {
      await perModeSwitch.setChecked(isPerMode);
      if (tab) await tab.click({ timeout: 5_000 });
      const picker = section.getByRole("button", { name });
      await picker.focus();
      await page.keyboard.press("Enter");
      await expect(search).toBeFocused();
      await page.keyboard.type("o");
      const count = await options.count();
      expect(count).toBeGreaterThan(2);

      for (let index = 0; index < count; index++) {
        await page.keyboard.press("ArrowDown");
        await expect(options.nth(index)).toBeFocused();
      }
      await page.keyboard.press("ArrowDown");
      await expect(options.nth(count - 1)).toBeFocused();
      await page.keyboard.press("Home");
      await expect(options.first()).toBeFocused();
      await page.keyboard.press("End");
      await expect(options.nth(count - 1)).toBeFocused();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowUp");
      await expect(search).toBeFocused();
      await expect(list).toBeVisible();

      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const second = (await options.nth(1).innerText()).trim();
      await page.keyboard.press("Enter");
      await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden({ timeout: 5_000 });
      await expect(
        section.getByRole("button", {
          name: new RegExp(`${name.source}${second}$`)
        })
      ).toBeFocused();
      await expect(drawer).toBeVisible();
    }
  });

  test("Appearance: switch between light and dark themes and verify theme layer updates", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await ensureInAppOnHome(page);
    await openAppearance(page);

    await page
      .getByTestId("modal-appearance-settings")
      .getByRole("checkbox", { name: "Sync theme with system", exact: true })
      .setChecked(false);

    const themeGroup = page.getByText("Theme", { exact: true }).first();
    await expect(themeGroup).toBeVisible({ timeout: 10_000 });

    const themeRoot = page.locator("#ntheme").first();
    await expect(themeRoot).toBeVisible({ timeout: 10_000 });

    const darkButton = page
      .getByRole("button", { name: "Dark", exact: true })
      .first();
    await darkButton.click({ timeout: 5_000 });
    await expect(themeRoot).toHaveClass(/dark/, { timeout: 5_000 });

    await closeSettings(page);
    await openAppearance(page);
    await expect(themeRoot).toHaveClass(/dark/, { timeout: 5_000 });

    const lightButton = page
      .getByRole("button", { name: "Light", exact: true })
      .first();
    await lightButton.click({ timeout: 5_000 });
    await expect(themeRoot).not.toHaveClass(/dark/, { timeout: 5_000 });

    await closeSettings(page);
    await openAppearance(page);
    await expect(themeRoot).not.toHaveClass(/dark/, { timeout: 5_000 });
  });

  test("Keyboard shortcuts: open from sidebar and assert same content visible", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared keyboard-shortcuts panel is not part of this product contract"
    );
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    await openKeyboardShortcuts(page);
    await assertKeyboardShortcutsContentVisible(page);
  });

  test("Interface: enable Hide shortcut hints, verify setting persists and toggle reflects it, then disable", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await ensureInAppOnHome(page);

    await openInterfaceSettings(page);
    const container = page.getByTestId("toggle-hide-shortcut-hints");
    await container.waitFor({ state: "visible", timeout: 5_000 });
    const checkbox = container.locator('input[type="checkbox"]');
    await checkbox.waitFor({ state: "visible", timeout: 3_000 });
    const wasChecked = await checkbox.isChecked().catch(() => false);
    if (!wasChecked) {
      await checkbox.setChecked(true, { force: true });
    }
    await expect(checkbox).toBeChecked({ timeout: 5_000 });

    await page.getByTestId("modal-close").click({ timeout: 5_000 });
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 5_000 });

    await openInterfaceSettings(page);
    const checkboxAfter = page
      .getByTestId("toggle-hide-shortcut-hints")
      .locator('input[type="checkbox"]');
    await expect(checkboxAfter).toBeChecked({ timeout: 5_000 });

    if (!wasChecked) {
      await checkboxAfter.click({ force: true });
    }
    await expect(checkboxAfter).toBeChecked({
      checked: wasChecked,
      timeout: 5_000
    });
    await page.getByTestId("modal-close").click({ timeout: 5_000 });
    await openInterfaceSettings(page);
    const checkboxRestored = page
      .getByTestId("toggle-hide-shortcut-hints")
      .locator('input[type="checkbox"]');
    await expect(checkboxRestored).toBeChecked({
      checked: wasChecked,
      timeout: 5_000
    });
    await page.getByTestId("modal-close").click({ timeout: 5_000 });
  });

  test("Interface: enable Hide menu bar on [ and verify [ hides/shows left nav, then disable", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await ensureInAppOnHome(page);

    await expect(page.getByTestId("leftnav-sidebar-toggle")).toBeVisible({
      timeout: 10_000
    });

    await openInterfaceSettings(page);
    const container = page.getByTestId("toggle-hide-menu-bar");
    await container.waitFor({ state: "visible", timeout: 5_000 });
    const checkbox = container.locator('input[type="checkbox"]');
    await checkbox.waitFor({ state: "visible", timeout: 3_000 });
    const wasChecked = await checkbox.isChecked().catch(() => false);
    if (!wasChecked) {
      await checkbox.click({ force: true });
    }
    await expect(checkbox).toBeChecked({ timeout: 5_000 });

    await closeSettings(page);

    await openInterfaceSettings(page);
    await expect(
      page.getByTestId("toggle-hide-menu-bar").locator('input[type="checkbox"]')
    ).toBeChecked({ timeout: 5_000 });
    await closeSettings(page);

    await expect(page.getByTestId("leftnav-sidebar-toggle")).toBeVisible({
      timeout: 5_000
    });

    await page.keyboard.press("[");
    await expect(page.getByTestId("leftnav-sidebar-toggle")).toBeHidden({
      timeout: 5_000
    });

    await page.keyboard.press("[");
    await expect(page.getByTestId("leftnav-sidebar-toggle")).toBeVisible({
      timeout: 5_000
    });

    await openInterfaceSettings(page);
    const checkbox2 = page
      .getByTestId("toggle-hide-menu-bar")
      .locator('input[type="checkbox"]');
    await checkbox2.setChecked(wasChecked, { force: true });
    await expect(checkbox2).toBeChecked({
      checked: wasChecked,
      timeout: 5_000
    });
    await closeSettings(page);
    await openInterfaceSettings(page);
    await expect(
      page.getByTestId("toggle-hide-menu-bar").locator('input[type="checkbox"]')
    ).toBeChecked({ checked: wasChecked, timeout: 5_000 });
    await closeSettings(page);
  });

  offlineTest("Keyboard shortcuts: See hot keys - open, verify list, close modals, then run each hot key and verify", async ({
    page
  }, testInfo) => {
    test.skip(
      !isNucleumProject(testInfo.project.name),
      "Shared hot-key matrix is not part of this product contract"
    );
    test.setTimeout(90_000);
    await openCalendarOffline(page);

    await openShortcutSettings(page);

    await page
      .getByRole("button", { name: /^See hot keys$/i })
      .first()
      .click({ timeout: 5_000 });

    await expect(
      page.getByText("Hot key shortcuts", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    const hotKeysPanel = page
      .locator("div")
      .filter({ hasText: /Hot key shortcuts/ })
      .filter({ hasText: "Page / Action" })
      .first();
    await expect(
      hotKeysPanel.getByText("Page / Action", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Shortcut", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Calendar", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Library", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Overview", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Toggle sidebar", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });

    await page
      .locator("#HOT_KEYS")
      .evaluate((el) => (el as HTMLElement).click());
    await expect(page.locator("#HOT_KEYS")).toBeHidden({ timeout: 10_000 });

    await page
      .locator("#cp")
      .getByTestId("modal-close")
      .click({ timeout: 5_000 });
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeHidden({
      timeout: 10_000
    });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expectCalendarChordOpensFromLibrary(page);

    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expectLibrarySurfaceVisible(page, 10_000);

    await page.keyboard.press("g");
    await page.keyboard.press("o");
    await expect(page.getByText(/Overview|Focus|Memory/i).first()).toBeVisible({
      timeout: 10_000
    });

    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expectLibrarySurfaceVisible(page, 10_000);

    await page.locator("body").click({ position: { x: 120, y: 240 } });
    await page.keyboard.press("Space");
    await assertSearchOrCommandBarInputVisible(page);
    await page.keyboard.press("Escape");
  });

  offlineTest("Keyboard shortcuts: See hot keys opens, verify each shortcut listed, then verify G C/G L/G F/G O/G P/[/Space trigger actions", async ({
    page
  }, testInfo) => {
    test.skip(
      !isNucleumProject(testInfo.project.name),
      "Shared hot-key matrix is not part of this product contract"
    );
    test.setTimeout(90_000);
    await page.addInitScript(ensureOfflineSessionId);
    await expect(async () => {
      await page.goto("/calendar", { waitUntil: "domcontentloaded" });
    }).toPass({ intervals: [250, 500, 1_000], timeout: 30_000 });
    await expect(
      page.getByTestId(/^calendar-layout-(classic|bird)$/)
    ).toBeVisible({ timeout: 45_000 });
    const appearanceDrawer = await openInterfaceSettings(page);

    const menuBarContainer = page.getByTestId("toggle-hide-menu-bar");
    await menuBarContainer.waitFor({ state: "visible", timeout: 5_000 });
    const menuBarCheckbox = menuBarContainer.locator('input[type="checkbox"]');
    const menuBarWasChecked = await menuBarCheckbox
      .isChecked()
      .catch(() => false);
    if (!menuBarWasChecked) {
      await menuBarContainer
        .locator("label:has(input[type='checkbox'])")
        .click({ timeout: 5_000 });
    }
    await expect(menuBarCheckbox).toBeChecked({ timeout: 5_000 });

    await closeAppearanceDrawer(appearanceDrawer);
    await openShortcutSettings(page);

    await page
      .getByRole("button", { name: /^See hot keys$/i })
      .first()
      .click({ timeout: 5_000 });

    await expect(
      page.getByText("Hot key shortcuts", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });

    const hotKeysPanel = page
      .locator("div")
      .filter({ hasText: /Hot key shortcuts/ })
      .filter({ hasText: "Page / Action" })
      .first();
    await expect(
      hotKeysPanel.getByText("Page / Action", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Shortcut", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });

    await expect(
      hotKeysPanel.getByText("Calendar", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Library", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Overview", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });
    await expect(
      hotKeysPanel.getByText("Toggle sidebar", { exact: true }).first()
    ).toBeVisible({
      timeout: 5_000
    });

    await page
      .locator("#HOT_KEYS")
      .evaluate((el) => (el as HTMLElement).click());
    await expect(page.locator("#HOT_KEYS")).toBeHidden({ timeout: 10_000 });

    await page
      .locator("#cp")
      .getByTestId("modal-close")
      .click({ timeout: 5_000 });
    await expect(page.getByTestId("settings-sidebar")).toBeHidden();
    await expectCalendarChordOpensFromLibrary(page);

    if (isFocusProject(testInfo.project.name)) {
      await page.keyboard.press("g");
      await page.keyboard.press("f");
      await expectCurrentSurfaceVisible(page, "focus.quickFocus");
      await page.getByPlaceholder("Search an objective to quick focus").blur();
    }

    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expectCurrentSurfaceVisible(page, "library");

    await page.keyboard.press("g");
    await page.keyboard.press("o");
    await expect(page.getByTestId("overview-tabs")).toBeVisible();

    await page.keyboard.press("g");
    await page.keyboard.press("p");
    const captureEditor = page.getByTestId("capture-editor");
    await expect(captureEditor).toBeVisible();
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await page.keyboard.press("Escape");
    await expect(captureEditor).toBeHidden();

    await page.locator("body").click({ position: { x: 100, y: 200 } });
    const appMenu = page.getByTestId("leftnav-sidebar-toggle");
    await expect(appMenu).toBeVisible();
    await page.keyboard.press("[");
    await expect(appMenu).toBeHidden();
    await page.keyboard.press("[");
    await expect(appMenu).toBeVisible();

    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expectCurrentSurfaceVisible(page, "library");

    await page.locator("body").click({ position: { x: 120, y: 240 } });
    await page.keyboard.press("Space");
    await assertSearchOrCommandBarInputVisible(page);
    await page.keyboard.press("Escape");

    if (!menuBarWasChecked) {
      const restoreDrawer = await openInterfaceSettings(page);
      await page
        .getByTestId("toggle-hide-menu-bar")
        .locator("label:has(input[type='checkbox'])")
        .click({ timeout: 5_000 });
      await expect(
        page
          .getByTestId("toggle-hide-menu-bar")
          .locator('input[type="checkbox"]')
      ).not.toBeChecked({ timeout: 5_000 });
      await closeAppearanceDrawer(restoreDrawer);
    }
  });

  test("Keyboard shortcuts: See markdown shortcuts opens (then close)", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    await openShortcutSettings(page);

    await page
      .getByRole("button", { name: /^See markdown shortcuts$/i })
      .first()
      .click({ timeout: 5_000 });

    const markdownDialog = page.getByRole("dialog");
    const markdownFallback = page.getByText(/markdown|shortcut/i).first();
    await expectAnyLocatorVisible([markdownDialog, markdownFallback], {
      message: "markdown shortcuts action opens its dialog",
      timeout: 5_000
    });
    await page.keyboard.press("Escape");
  });

  test("Keyboard shortcuts: shortcut rows have editable key (Command bar, Edit mode, Search, Go back, Go forward)", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization panel is not part of this product contract"
    );
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    await openShortcutSettings(page);

    const panel = page.getByTestId("keyboard-shortcut-settings");
    await panel.scrollIntoViewIfNeeded();
    for (const label of [
      "Command bar",
      "Edit mode",
      "Search",
      "Go back",
      "Go forward"
    ]) {
      await expect(panel.getByText(label, { exact: true }).first()).toBeVisible(
        {
          timeout: 8_000
        }
      );
    }
    const shortcutInputs = panel.locator(
      'input[placeholder="record shortcut"]'
    );
    await expect(shortcutInputs.first()).toBeVisible({ timeout: 8_000 });
    expect(await shortcutInputs.count()).toBeGreaterThanOrEqual(5);
  });

  for (const { key, from, to } of [
    { key: "Tab", from: "Clear", to: "Accept" },
    { key: "Shift+Tab", from: "Accept", to: "Clear" },
    { key: "Space", from: "Clear", to: "input" },
    { key: "Enter", from: "Accept", to: "trigger" }
  ]) {
    offlineTest(`Keyboard shortcuts: recorder keeps ${key} when an app shortcut matches`, async ({
      page
    }, testInfo) => {
      test.skip(
        !isMemorySettingsProject(testInfo.project.name),
        "Shared shortcut-customization flow is not part of this product contract"
      );
      test.setTimeout(60_000);
      await page.addInitScript(ensureOfflineSessionId);
      await ensureInAppOnHome(page);

      if (key !== "Space") {
        const storePath = resolveRepoFsImportPath(
          "client/shared-state/shortcuts/shortcuts.store.ts"
        );
        const source = await page.request.get(storePath);
        test.skip(
          !source.ok() ||
            !/javascript/.test(source.headers()["content-type"] ?? ""),
          "Seeding a conflicting shortcut requires the Vite dev server"
        );
        const result = await page.evaluate(
          async ({ storePath, action, shortcut }) => {
            const { keyboardShortcuts } = await import(storePath);
            return (await keyboardShortcuts.saveShortcut(action, shortcut)).ok;
          },
          {
            storePath,
            action: Action.CMD,
            shortcut: {
              key: key === "Shift+Tab" ? "Tab" : key,
              modifiers: key === "Shift+Tab" ? [ModifierKey.SHIFT] : []
            }
          }
        );
        expect(result).toBe(true);
      }

      await openShortcutSettings(page);
      const panel = page.getByTestId("keyboard-shortcut-settings");
      const row = panel.getByText("Search", { exact: true }).locator("..");
      const trigger = row.getByRole("button", {
        name: /^Record shortcut for Search/
      });
      const field = row.getByPlaceholder("record shortcut", { exact: true });
      const control = (name: string) =>
        row.getByRole("button", { name, exact: true });
      const saved = await field.inputValue();
      await trigger.click();
      await expect(field).toBeFocused();
      await page.keyboard.press("Control+Shift+KeyH");
      await expect(field).toHaveValue(/H$/i);
      const draft = await field.inputValue();
      await page.keyboard.press("Tab");
      await expect(control("Clear")).toBeFocused();
      if (from === "Accept") await page.keyboard.press("Tab");
      await expect(control(from)).toBeFocused();

      await page.keyboard.press(key);
      if (to === "trigger") {
        await expect(trigger).toBeFocused();
        await expect(field).toHaveValue(draft);
        await closeSettings(page);
        await openShortcutSettings(page);
        await expect(field).toHaveValue(draft);
      } else {
        if (to === "input") {
          await expect(field).toBeFocused();
          await expect(field).toHaveValue("");
        } else {
          await expect(control(to)).toBeFocused();
          await expect(field).toHaveValue(draft);
        }
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
        await expect(field).toHaveValue(saved);
      }
      await expect(panel).toBeVisible();
      await expect(page.getByTestId("command-bar-input")).toBeHidden();
    });
  }

  offlineTest("Keyboard shortcuts: a command bar chord stays in the recorder on Accept", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization flow is not part of this product contract"
    );
    await page.addInitScript(ensureOfflineSessionId);
    await ensureInAppOnHome(page);
    const chord = `${await browserShortcutModifier(page)}+KeyK`;
    const commandBar = page.getByTestId("command-bar-input");
    await page.keyboard.press(chord);
    await expect(commandBar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(commandBar).toBeHidden();
    await openShortcutSettings(page);

    const panel = page.getByTestId("keyboard-shortcut-settings");
    await panel
      .getByRole("button", { name: /^Record shortcut for Search/ })
      .click();
    const accept = panel.getByRole("button", { name: "Accept", exact: true });
    await accept.focus();
    await page.keyboard.press(chord);

    await expect(commandBar).toBeHidden();
    await expect(accept).toBeFocused();
  });

  offlineTest("Keyboard shortcuts: leaving the recorder cancels recording and keeps the new focus", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization flow is not part of this product contract"
    );
    await page.addInitScript(ensureOfflineSessionId);
    await ensureInAppOnHome(page);
    await openShortcutSettings(page);

    const panel = page.getByTestId("keyboard-shortcut-settings");
    const row = panel.getByText("Search", { exact: true }).locator("..");
    const field = row.getByPlaceholder("record shortcut", { exact: true });
    const saved = await field.inputValue();
    const trigger = row.getByRole("button", {
      name: /^Record shortcut for Search/
    });
    const clear = row.getByRole("button", { name: "Clear", exact: true });
    const reset = row.getByRole("button", {
      name: "Reset to old value",
      exact: true
    });

    for (const { key, destination } of [
      { key: "Shift+Tab", destination: "Edit mode" },
      { key: "Tab", destination: "Go back" }
    ]) {
      await trigger.click();
      await expect(field).toBeFocused();
      await page.keyboard.press("Control+Shift+KeyH");
      await expect(field).toHaveValue(/H$/i);
      if (key === "Tab") await reset.focus();
      await page.keyboard.press(key);

      await expect(
        panel.getByRole("button", {
          name: new RegExp(`^Record shortcut for ${destination}`)
        })
      ).toBeFocused();
      await expect(clear).toBeHidden();
      await expect(trigger).toBeVisible();
      await expect(field).toHaveValue(saved);
    }
  });

  async function changeShortcutAndClose(
    page: import("@playwright/test").Page,
    panel: import("@playwright/test").Locator,
    rowLabel: string,
    newCombo: string
  ) {
    await panel.scrollIntoViewIfNeeded();
    const row = panel.getByText(rowLabel, { exact: true }).locator("..");
    await expect(row).toBeVisible({ timeout: 8_000 });
    await row.locator("button").first().click({ timeout: 5_000 });
    const input = row.locator('input[placeholder="record shortcut"]');
    await input.waitFor({ state: "visible", timeout: 3_000 });
    await input.focus();
    await page.keyboard.press(newCombo);
    const expectedKey = newCombo.split("+").at(-1)?.replace(/^Key/, "");
    await expect(input).toHaveValue(new RegExp(`${expectedKey}$`, "i"), {
      timeout: 5_000
    });
    const savedValue = await input.inputValue();
    const acceptButton = row
      .getByTestId("shortcut-accept")
      .locator("button")
      .first();
    await acceptButton.click({ timeout: 5_000 });
    await expect(acceptButton).toBeHidden({ timeout: 5_000 });
    expect(savedValue).not.toBe("");
    await closeSettings(page);

    await openShortcutSettings(page);
    const reopenedRow = page
      .getByTestId("keyboard-shortcut-settings")
      .getByText(rowLabel, { exact: true })
      .locator("..");
    await expect(
      reopenedRow.locator('input[placeholder="record shortcut"]')
    ).toHaveValue(savedValue, { timeout: 5_000 });
    await closeSettings(page);
  }

  async function resetShortcutAndClose(
    page: import("@playwright/test").Page,
    rowLabel: string,
    defaultCombo: string
  ) {
    await openShortcutSettings(page);
    const panel2 = page.getByTestId("keyboard-shortcut-settings");
    await panel2.scrollIntoViewIfNeeded();
    const row2 = panel2.getByText(rowLabel, { exact: true }).locator("..");
    await row2.locator("button").first().click({ timeout: 5_000 });
    const input2 = row2.locator('input[placeholder="record shortcut"]');
    await input2.focus();
    await page.keyboard.press(defaultCombo);
    const expectedKey = defaultCombo.split("+").at(-1)?.replace(/^Key/, "");
    await expect(input2).toHaveValue(new RegExp(`${expectedKey}$`, "i"), {
      timeout: 5_000
    });
    const restoredValue = await input2.inputValue();
    const acceptButton = row2
      .getByTestId("shortcut-accept")
      .locator("button")
      .first();
    await acceptButton.click({ timeout: 5_000 });
    await expect(acceptButton).toBeHidden({ timeout: 5_000 });
    expect(restoredValue).not.toBe("");
    await closeSettings(page);

    await openShortcutSettings(page);
    const reopenedRow = page
      .getByTestId("keyboard-shortcut-settings")
      .getByText(rowLabel, { exact: true })
      .locator("..");
    await expect(
      reopenedRow.locator('input[placeholder="record shortcut"]')
    ).toHaveValue(restoredValue, { timeout: 5_000 });
    await closeSettings(page);
  }

  test("Keyboard shortcuts: change Command bar shortcut, verify it opens command bar, then reset to default", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization flow is not part of this product contract"
    );
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    const panel = page.getByTestId("keyboard-shortcut-settings");

    const modifier = await browserShortcutModifier(page);
    const newCombo = `${modifier}+Shift+Alt+KeyO`;
    const defaultCombo = `${modifier}+KeyK`;

    await openShortcutSettings(page);
    await changeShortcutAndClose(page, panel, "Command bar", newCombo);

    await page.keyboard.press(newCombo);
    await expect(page.getByTestId("command-bar-input")).toBeVisible({
      timeout: 10_000
    });
    await page.keyboard.press("Escape");
    await page.keyboard.press(`${modifier}+Escape`);
    await expect(page.locator("#CMD")).toBeHidden({ timeout: 10_000 });

    await resetShortcutAndClose(page, "Command bar", defaultCombo);
  });

  test("Keyboard shortcuts: change Search shortcut, verify it opens search, then reset to default", async ({
    page
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization flow is not part of this product contract"
    );
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    const panel = page.getByTestId("keyboard-shortcut-settings");
    const modifier = await browserShortcutModifier(page);
    const newCombo = `${modifier}+Shift+Alt+KeyK`;
    const defaultCombo = `${modifier}+Shift+KeyK`;

    await openShortcutSettings(page);
    await changeShortcutAndClose(page, panel, "Search", newCombo);

    await page.keyboard.press(newCombo);
    await expect(
      page.getByPlaceholder(/Start typing to search|Type here to search/i)
    ).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Escape");

    await resetShortcutAndClose(page, "Search", defaultCombo);
  });

  offlineSeededTest("Keyboard shortcuts: change Edit mode shortcut, verify it triggers, then reset to default", async ({
    page,
    seed
  }, testInfo) => {
    test.skip(
      !isMemorySettingsProject(testInfo.project.name),
      "Shared shortcut-customization flow is not part of this product contract"
    );
    test.setTimeout(90_000);
    await openCalendarOffline(page);
    const panel = page.getByTestId("keyboard-shortcut-settings");
    const modifier = await browserShortcutModifier(page);
    const newCombo = `${modifier}+Shift+Alt+KeyE`;
    const defaultCombo = `${modifier}+KeyE`;

    await openShortcutSettings(page);
    await changeShortcutAndClose(page, panel, "Edit mode", newCombo);

    const collection = await seed.collections.collection({
      prefix: "E2E Edit mode shortcut"
    });
    await openResourceRecord(page, testInfo.project.name, "collection", {
      id: collection.id
    });
    await expect(
      page.getByRole("button", { name: "Enter edit mode", exact: true })
    ).toBeVisible();
    const titleEditor = page.getByPlaceholder("Collection title", {
      exact: true
    });
    await expect(titleEditor).toBeHidden();
    await page.keyboard.press(newCombo);
    await expect(titleEditor).toBeVisible();
    await expect(titleEditor).toHaveValue(collection.label);
    await page.keyboard.press(newCombo);
    await expect(titleEditor).toBeHidden();

    await resetShortcutAndClose(page, "Edit mode", defaultCombo);
  });

  for (const [direction, key] of [
    ["back", "KeyB"],
    ["forward", "KeyF"]
  ] as const) {
    const shortcut = `Go ${direction}`;
    test(`Keyboard shortcuts: change ${shortcut} shortcut, verify it navigates ${direction}, then reset to default`, async ({
      page
    }, testInfo) => {
      test.skip(
        !isMemorySettingsProject(testInfo.project.name),
        "Shared shortcut-customization flow is not part of this product contract"
      );
      test.setTimeout(90_000);
      await ensureInAppOnHome(page);
      await page.getByRole("button", { name: /^Calendar$/i }).first().click();
      await expect(page).toHaveURL(/\/calendar\/[^/]+\/[^/?]+/);
      const calendarUrl = page.url();
      await page
        .getByRole("button", { name: /^Overview$/i })
        .first()
        .click({ timeout: 8_000 });
      await expect(page).toHaveURL((url) =>
        /^\/overview\/[^/]+\/?$/.test(url.pathname)
      );
      const overviewUrl = page.url();

      const modifier = await browserShortcutModifier(page);
      if (direction === "forward") {
        await page.keyboard.press(`${modifier}+Shift+KeyB`);
        await expect(page).toHaveURL(calendarUrl);
      }

      await openShortcutSettings(page);
      const panel = page.getByTestId("keyboard-shortcut-settings");
      const newCombo = `${modifier}+Shift+Alt+${key}`;
      await changeShortcutAndClose(page, panel, shortcut, newCombo);

      await page.keyboard.press(newCombo);
      await expect(page).toHaveURL(
        direction === "back" ? calendarUrl : overviewUrl
      );
      if (direction === "back") {
        await expect(
          page.getByRole("button", { name: "Previous calendar period" })
        ).toBeVisible();
      } else {
        const overviewTabs = page.getByTestId("overview-tabs");
        await expect(
          isNucleumProject(testInfo.project.name)
            ? overviewTabs
            : overviewTabs.getByRole("tab", { selected: true })
        ).toBeVisible();
      }

      await resetShortcutAndClose(page, shortcut, `${modifier}+Shift+${key}`);
    });
  }
});

test.describe("settings - Interface size (shared) @settings", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => {
      const reqUrl = route.request().url();
      if (/accounts\.google\.com/i.test(reqUrl)) route.abort();
      else route.continue();
    });
  });

  /**
   * Opens Appearance from the Settings sidebar and waits for its Interface
   * size setting. Returns the slider and the label that names the size.
   */
  async function openInterfaceSize(page: import("@playwright/test").Page) {
    await openSettings(page);
    await expect(
      page.getByText("Settings", { exact: true }).first()
    ).toBeVisible({
      timeout: 10_000
    });
    await page
      .getByTestId("settings-sidebar")
      .getByRole("button", { name: /^Appearance$/i })
      .click({ timeout: 5_000 });
    const setting = page.getByTestId("interface-size-setting");
    await expect(setting).toBeVisible({ timeout: 10_000 });
    return {
      setting,
      slider: setting.getByRole("slider"),
      label: setting.getByTestId("interface-size-value")
    };
  }

  test("Interface size: Appearance shows the size slider and its range", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    const { setting, slider, label } = await openInterfaceSize(page);

    await expect(
      setting.getByText("Interface size", { exact: true })
    ).toBeVisible({ timeout: 5_000 });
    await expect(setting.getByText("Smaller", { exact: true })).toBeVisible();
    await expect(setting.getByText("Larger", { exact: true })).toBeVisible();
    await expect(slider).toHaveAttribute("min", "0");
    await expect(slider).toHaveAttribute("max", "2");
    await expect(slider).toHaveValue("1");
    await expect(label).toHaveText("Default");
    await expect(
      page
        .getByTestId("settings-sidebar")
        .getByRole("button", { name: /^Accessibility$/i })
    ).toHaveCount(0);
  });

  test("Interface size: smaller, default and larger name the size they set", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    const { slider, label } = await openInterfaceSize(page);

    await slider.fill("0");
    await expect(label).toHaveText("Smaller -2");

    await slider.fill("2");
    await expect(label).toHaveText("Larger +2");

    await slider.fill("1");
    await expect(label).toHaveText("Default");

    await closeSettings(page);
    const reopened = await openInterfaceSize(page);
    await expect(reopened.slider).toHaveValue("1");
    await expect(reopened.label).toHaveText("Default");
  });

  test("Interface size: a larger size stays after closing and reopening", async ({
    page
  }) => {
    test.setTimeout(45_000);
    await ensureInAppOnHome(page);
    const { slider, label } = await openInterfaceSize(page);

    await slider.fill("2");
    await expect(label).toHaveText("Larger +2");

    await closeSettings(page);
    const reopened = await openInterfaceSize(page);
    await expect(reopened.slider).toHaveValue("2");
    await expect(reopened.label).toHaveText("Larger +2");

    await reopened.slider.fill("1");
    await expect(reopened.label).toHaveText("Default");
  });

  test("Interface size: changing it changes the root font size", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await ensureInAppOnHome(page);
    const rootFontSize = () =>
      page.evaluate(() =>
        parseFloat(getComputedStyle(document.documentElement).fontSize)
      );

    const { slider, label } = await openInterfaceSize(page);
    await slider.fill("1");
    await expect(label).toHaveText("Default");
    const fontSizeDefault = await rootFontSize();
    expect(fontSizeDefault).toBeGreaterThan(0);

    await slider.fill("2");
    await expect(label).toHaveText("Larger +2");
    await expect.poll(rootFontSize).toBeGreaterThan(fontSizeDefault);

    await slider.fill("0");
    await expect(label).toHaveText("Smaller -2");
    await expect.poll(rootFontSize).toBeLessThan(fontSizeDefault);

    await slider.fill("1");
    await expect(label).toHaveText("Default");
    await expect.poll(rootFontSize).toBe(fontSizeDefault);
  });
});
