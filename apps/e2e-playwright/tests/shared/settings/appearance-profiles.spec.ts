import { test, expect, type Locator, type Page } from "@playwright/test";
import { Resource } from "@nucleum/schema";
import { isStaticE2EBuild } from "../../../config/e2e.config";
import {
  ensureInAppOnHome,
  isCloudAuthModeActive,
  runCommand
} from "../../utils/helpers";
import { resolveRepoFsImportPath } from "../../utils/repo-fs";
import { openSettings, selectAppStyle } from "../../utils/settings";

const preferencesStorage = {
  modulePath: resolveRepoFsImportPath("client/datafn/datafn.store.ts"),
  key: Resource.globalPreferences
};

type AppStyleField = "appStyle" | "darkAppStyle";

/** The selection a test changes, kept so it can be put back afterwards. */
type OriginalSelection = {
  shownStyle: string;
  styleField: AppStyleField;
  storedStyle: string | null;
  appliedProfileId: string | null;
};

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

/** Reads the stored appearance; a value that was never stored reads as null. */
async function readStoredAppearance(page: Page) {
  return page.evaluate(async ({ modulePath, key }) => {
    const { datafn } = await import(modulePath);
    const stored = await datafn.kv.get(key);
    const profiles = Object.values(stored?.appearanceProfiles ?? {}) as ({
      name: string;
    } | null)[];
    return {
      appStyle: (stored?.appearance?.appStyle ?? null) as string | null,
      darkAppStyle: (stored?.appearance?.darkAppStyle ?? null) as string | null,
      appliedProfileId: (stored?.appliedAppearanceProfileId ?? null) as
        string | null,
      profileNames: profiles.flatMap((profile) => profile?.name ?? [])
    };
  }, preferencesStorage);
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
    .poll(() => readStoredAppearance(page), { message })
    .toMatchObject(expected);
}

/** Reloads the app and reopens Appearance. */
async function reloadAppearanceProfiles(page: Page) {
  await closeAppearance(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await ensureInAppOnHome(page);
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
async function readEditedAppStyleField(page: Page): Promise<AppStyleField> {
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

/** Reads the applied profile and app style before a test changes them. */
async function readOriginalSelection(
  page: Page,
  shownStyle: string
): Promise<OriginalSelection> {
  const styleField = await readEditedAppStyleField(page);
  if (isStaticE2EBuild) {
    return {
      shownStyle,
      styleField,
      storedStyle: null,
      appliedProfileId: null
    };
  }
  const stored = await readStoredAppearance(page);
  return {
    shownStyle,
    styleField,
    storedStyle: stored[styleField],
    appliedProfileId: stored.appliedProfileId
  };
}

/**
 * Puts the applied profile and the exact stored app style back. The page
 * cannot do this: applying a profile replaces the whole appearance, and
 * picking a style in dark mode ends its inheritance from light mode. A light
 * style that was never stored is stored as the default it was shown as.
 */
async function restoreStoredSelection(page: Page, original: OriginalSelection) {
  const { styleField, shownStyle, appliedProfileId } = original;
  const style =
    original.storedStyle ?? (styleField === "appStyle" ? shownStyle : null);
  await page.evaluate(
    async ({ modulePath, key, styleField, style, appliedProfileId }) => {
      const { datafn } = await import(modulePath);
      const stored = await datafn.kv.get(key);
      const result = await datafn.kv.merge(key, {
        appearance: { ...stored?.appearance, [styleField]: style },
        appliedAppearanceProfileId: appliedProfileId
      });
      if (!result.ok) {
        throw new Error("The original appearance could not be stored again");
      }
    },
    { ...preferencesStorage, styleField, style, appliedProfileId }
  );
  await expectStoredAppearance(
    page,
    { [styleField]: style, appliedProfileId },
    "The original app style and applied profile should be stored again"
  );
  if (!isCloudAuthModeActive()) return;
  await expect
    .poll(
      () =>
        page.evaluate(async (modulePath) => {
          const { datafn } = await import(modulePath);
          return (await datafn.sync.refreshStatus()).pendingChanges as number;
        }, preferencesStorage.modulePath),
      {
        message: "The restored appearance should reach the account",
        timeout: 20_000
      }
    )
    .toBe(0);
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
  let name: string;
  let original: OriginalSelection | undefined;

  test.beforeEach(() => {
    name = `E2E cmd profile ${Date.now()}`;
    original = undefined;
  });

  test.afterEach(async ({ page }) => {
    if (!original) return;
    await ensureInAppOnHome(page);
    const profiles = await openAppearanceProfiles(page);
    const chip = profiles.getByTitle(name, { exact: true });
    try {
      if ((await chip.count()) > 0) {
        await deleteProfile(page, profiles, name);
        await expect(chip).toHaveCount(0);
      }
      await expectStoredAppearance(
        page,
        { profileNames: expect.not.arrayContaining([name]) },
        "The test profile should be gone from storage"
      );
    } finally {
      if (isStaticE2EBuild) await selectAppStyle(page, original.shownStyle);
      else await restoreStoredSelection(page, original);
    }
  });

  test("labels the applied profile and keeps unsaved edits when re-selected", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await ensureInAppOnHome(page);

    let profiles = await openAppearanceProfiles(page);
    const { originalStyle, otherStyle } = await readAppStyles(page);
    original = await readOriginalSelection(page, originalStyle);
    const { styleField } = original;

    await saveNewProfile(page, profiles, name);
    const chip = profiles.getByTitle(name, { exact: true });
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
    await reloadAppearanceProfiles(page);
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

    await deleteProfile(page, profiles, name);
    await expect(chip).toHaveCount(0);
  });
});
