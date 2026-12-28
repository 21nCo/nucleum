import { test, expect, type Locator, type Page } from "@playwright/test";
import { getProductNavConfig } from "@nucleum/client/config/product-nav.config";
import { Resource } from "@nucleum/schema";
import {
  isStaticE2EBuild,
  requireE2EProduct
} from "../../../config/e2e.config";
import { ensureInAppOnHome, runCommand } from "../../utils/helpers";
import {
  ensureOfflineSessionId,
  resolveRepoFsImportPath
} from "../../utils/repo-fs";
import { openSettings, selectAppStyle } from "../../utils/settings";

/**
 * Opens the product home with a local-only session, whatever the auth mode.
 * `ensureInAppOnHome` needs an account session in the cloud modes.
 */
async function openHomeSignedOut(page: Page) {
  const product = requireE2EProduct(test.info().project.name);
  const home = `/${getProductNavConfig(product).homePath}`;
  await page.addInitScript(ensureOfflineSessionId);
  await expect(async () => {
    await page.goto(home, { waitUntil: "domcontentloaded" });
  }).toPass({ intervals: [250, 500, 1_000], timeout: 30_000 });
  await expect(
    page.getByRole("button", { name: /command bar/i }).first()
  ).toBeVisible({ timeout: 45_000 });
}

async function openAppearanceProfiles(page: Page) {
  await openSettings(page);
  await page
    .getByTestId("settings-sidebar")
    .getByRole("button", { name: /^Appearance$/i })
    .click({ timeout: 5_000 });
  const profiles = page.getByTestId("appearance-profiles");
  await expect(profiles).toBeVisible({ timeout: 10_000 });
  return profiles;
}

async function closeAppearance(page: Page) {
  await page.getByTestId("modal-close").first().click({ timeout: 5_000 });
  await expect(page.getByTestId("appearance-profiles")).toBeHidden({
    timeout: 5_000
  });
}

/**
 * Waits until the stored preferences match, since the UI updates before the
 * write lands. Static builds expose no DataFn module, so there only the
 * checks after a reload apply.
 */
async function expectStoredAppearance(
  page: Page,
  expected: Record<string, unknown>,
  message: string
) {
  if (isStaticE2EBuild) return;
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ modulePath, key }) => {
            const { datafn } = await import(modulePath);
            const stored = await datafn.kv.get(key);
            const profiles = Object.values(
              stored?.appearanceProfiles ?? {}
            ) as ({ name: string } | null)[];
            return {
              appStyle: stored?.appearance?.appStyle,
              darkAppStyle: stored?.appearance?.darkAppStyle,
              profileNames: profiles.flatMap((profile) => profile?.name ?? [])
            };
          },
          {
            modulePath: resolveRepoFsImportPath(
              "client/datafn/datafn.store.ts"
            ),
            key: Resource.globalPreferences
          }
        ),
      { message }
    )
    .toMatchObject(expected);
}

/** Reloads the app and reopens Appearance. */
async function reloadAppearanceProfiles(
  page: Page,
  openHome = ensureInAppOnHome
) {
  await closeAppearance(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await openHome(page);
  return openAppearanceProfiles(page);
}

function appStyleOption(page: Page, style: string) {
  return page.locator(`[data-app-style-option="${style}"]`).first();
}

/** Returns the selected app style and a different one to switch to. */
async function readAppStyles(page: Page) {
  const originalStyle =
    (await page
      .locator('[data-testid="app-style-option"][aria-pressed="true"]')
      .first()
      .getAttribute("data-app-style-option")) ?? "boxed";
  const otherStyle = originalStyle === "rounded" ? "boxed" : "rounded";
  return { originalStyle, otherStyle };
}

/**
 * Names the stored field the visible app style selector edits: dark mode has
 * its own once it is set apart from light mode.
 */
async function readEditedAppStyleField(page: Page) {
  const isEditingDark = await page
    .getByTestId("color-scheme-dark-picker")
    .isVisible();
  return isEditingDark ? "darkAppStyle" : "appStyle";
}

async function saveNewProfile(page: Page, profiles: Locator, name: string) {
  await profiles.getByTestId("appearance-profile-save-new").click();
  await page.getByTestId("appearance-profile-name").fill(name);
  await page.getByTestId("appearance-profile-name").press("Enter");
}

async function openProfileMenu(profiles: Locator, name: string) {
  await profiles
    .locator(`[data-profile-id]`)
    .filter({ hasText: name })
    .locator("..")
    .getByTestId("appearance-profile-menu")
    .click();
}

async function deleteProfile(page: Page, profiles: Locator, name: string) {
  await openProfileMenu(profiles, name);
  await page.locator('[data-context-menu-item-id="delete"]').click();
}

/** Selects the given app style again and closes Appearance. */
async function restoreAppStyle(page: Page, style: string) {
  await selectAppStyle(page, style);
  await closeAppearance(page);
}

test.describe("settings - appearance profiles @settings", () => {
  test("save, modify, update, persist across reload, rename, and delete a profile", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);
    const name = `E2E profile ${Date.now()}`;

    let profiles = await openAppearanceProfiles(page);
    const { originalStyle, otherStyle } = await readAppStyles(page);

    await profiles.getByTestId("appearance-profile-save-new").click();
    await page.getByTestId("appearance-profile-name").press("Escape");
    await expect(page.getByTestId("appearance-profile-name")).toBeHidden();
    await expect(profiles).toBeVisible();

    await saveNewProfile(page, profiles, name);
    const chip = profiles
      .getByTestId("appearance-profile-option")
      .filter({ hasText: name });
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(
      profiles.getByTestId("appearance-profile-modified")
    ).toBeHidden();

    await appStyleOption(page, otherStyle).click();
    const modified = profiles.getByTestId("appearance-profile-modified");
    await expect(modified).toBeVisible();
    await expect(
      modified.getByText(`You changed '${name}'`, { exact: true })
    ).toBeVisible();

    await profiles.getByTestId("appearance-profile-update").click();
    await expect(
      profiles.getByTestId("appearance-profile-modified")
    ).toBeHidden();

    profiles = await reloadAppearanceProfiles(page);
    const reloadedChip = profiles
      .getByTestId("appearance-profile-option")
      .filter({ hasText: name });
    await expect(reloadedChip).toHaveAttribute("aria-pressed", "true");
    await expect(
      profiles.getByTestId("appearance-profile-modified")
    ).toBeHidden();
    await expect(appStyleOption(page, otherStyle)).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const renamed = `${name} renamed`;
    await openProfileMenu(profiles, name);
    await page.locator('[data-context-menu-item-id="rename"]').focus();
    await page.keyboard.press("Enter");
    const nameInput = page.getByTestId("appearance-profile-name");
    await expect(nameInput).toBeVisible();
    await expect(nameInput).toHaveValue(name);
    await expect
      .poll(
        () =>
          nameInput.evaluate((input: HTMLInputElement) =>
            input.value.slice(
              input.selectionStart ?? 0,
              input.selectionEnd ?? 0
            )
          ),
        { message: "Rename should select the current profile name" }
      )
      .toBe(name);
    await expect(
      profiles.getByRole("button", { name: "Save", exact: true })
    ).toBeVisible();
    await expect(
      profiles.getByRole("button", { name: "Cancel", exact: true })
    ).toBeVisible();
    await page.keyboard.type(renamed);
    await page.keyboard.press("Enter");
    await expect(nameInput).toBeHidden();
    const renamedChip = profiles
      .getByTestId("appearance-profile-option")
      .filter({ hasText: renamed });
    await expect(renamedChip).toHaveAttribute("aria-pressed", "true");
    await expectStoredAppearance(
      page,
      { profileNames: expect.arrayContaining([renamed]) },
      "The renamed profile should be stored"
    );

    profiles = await reloadAppearanceProfiles(page);
    await expect(renamedChip).toHaveAttribute("aria-pressed", "true");

    await deleteProfile(page, profiles, renamed);
    await expect(reloadedChip).toHaveCount(0);
    await expect(renamedChip).toHaveCount(0);
    await expectStoredAppearance(
      page,
      { profileNames: expect.not.arrayContaining([renamed]) },
      "The deleted profile should be gone from storage"
    );

    await reloadAppearanceProfiles(page);
    await expect(renamedChip).toHaveCount(0);

    await restoreAppStyle(page, originalStyle);
  });
});

test.describe("settings - appearance profiles in the command bar @settings", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("labels the applied profile and keeps unsaved edits when re-selected", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await openHomeSignedOut(page);
    const name = "E2E cmd profile";

    let profiles = await openAppearanceProfiles(page);
    const { otherStyle } = await readAppStyles(page);
    const styleField = await readEditedAppStyleField(page);

    await saveNewProfile(page, profiles, name);
    const chip = profiles
      .getByTestId("appearance-profile-option")
      .filter({ has: page.getByText(name, { exact: true }) });
    await expect(chip).toHaveAttribute("aria-pressed", "true");

    await selectAppStyle(page, otherStyle);
    const modified = profiles.getByTestId("appearance-profile-modified");
    const modifiedMessage = modified.getByText(`You changed '${name}'`, {
      exact: true
    });
    await expect(modifiedMessage).toBeVisible();
    await expectStoredAppearance(
      page,
      {
        [styleField]: otherStyle,
        profileNames: expect.arrayContaining([name])
      },
      "The new profile and the unsaved app style should be stored"
    );
    await reloadAppearanceProfiles(page, openHomeSignedOut);
    await expect(modifiedMessage).toBeVisible();
    await closeAppearance(page);

    await runCommand(page, "Switch appearance profile", "click");
    const appliedRow = page
      .getByTestId("appearance-profile-command-result")
      .filter({ hasText: name });
    const search = page.getByTestId("command-bar-input");
    await expect(async () => {
      await search.fill("");
      await search.fill("e");
      await expect(appliedRow).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await expect(appliedRow).toHaveAttribute("data-applied", "true");
    await expect(
      appliedRow.getByText("Applied", { exact: true })
    ).toBeVisible();

    const defaultRow = page.locator(
      '[data-command-profile-id="builtin:default"]'
    );
    await expect(defaultRow).toHaveAttribute("data-applied", "false");
    await expect(defaultRow.getByText("Applied", { exact: true })).toHaveCount(
      0
    );

    await appliedRow.click();
    await expect(page.getByTestId("modal-CMD")).toBeHidden({ timeout: 5_000 });

    profiles = await openAppearanceProfiles(page);
    await expect(appStyleOption(page, otherStyle)).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(modifiedMessage).toBeVisible();
  });
});
