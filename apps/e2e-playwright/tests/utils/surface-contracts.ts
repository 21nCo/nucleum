import { expect, type Locator, type Page } from "@playwright/test";
import {
  resolveSurfaceContract,
  type E2EProduct,
  type SurfaceContract,
  type SurfaceKey
} from "../../config/e2e.config";
import { E2EContractError } from "./contract-error";
import { expectAnyLocatorVisible } from "./locator-assertions";

function getAnchorLocators(page: Page, contract: SurfaceContract): Locator[] {
  const byTestIds = contract.anchorTestIds.map((testId) =>
    page.getByTestId(testId)
  );
  const byRoles =
    contract.anchorRoles?.map((anchor) =>
      anchor.name
        ? page.getByRole(anchor.role, { name: anchor.name }).first()
        : page.getByRole(anchor.role).first()
    ) ?? [];
  const byTexts =
    contract.anchorTexts?.map((anchor) =>
      typeof anchor === "string"
        ? page.getByText(anchor, { exact: true }).first()
        : page.getByText(anchor).first()
    ) ?? [];
  return [...byTestIds, ...byRoles, ...byTexts];
}

export function getSurfaceContract(
  projectName: E2EProduct,
  surface: SurfaceKey
): SurfaceContract {
  const contract = resolveSurfaceContract(projectName, surface);
  if (!contract) {
    throw new E2EContractError(
      "E2E_SEL_001",
      `Surface contract "${surface}" is not defined for project "${projectName}".`
    );
  }
  const hasAnchors =
    contract.anchorTestIds.length > 0 ||
    (contract.anchorRoles?.length ?? 0) > 0 ||
    (contract.anchorTexts?.length ?? 0) > 0;
  if (!hasAnchors) {
    throw new E2EContractError(
      "E2E_SEL_001",
      `Surface contract "${surface}" has no semantic anchors for project "${projectName}".`
    );
  }
  return contract;
}

/** Trim trailing slashes without changing the root pathname. */
function trimTrailingSlashes(pathname: string): string {
  let end = pathname.length;
  while (end > 1 && pathname[end - 1] === "/") end--;
  return pathname.slice(0, end) || "/";
}

/** Whether a pathname is the route itself or one of its descendants. */
function isPathWithinRoute(pathname: string, routePathname: string): boolean {
  const path = trimTrailingSlashes(pathname);
  const route = trimTrailingSlashes(routePathname);
  return path === route || path.startsWith(`${route}/`);
}

export async function expectSurfaceVisible(
  page: Page,
  projectName: E2EProduct,
  surface: SurfaceKey
): Promise<void> {
  const contract = getSurfaceContract(projectName, surface);
  try {
    if (contract.route) {
      const expectedPath = new URL(contract.route, page.url()).pathname;
      await page.waitForURL(
        (url) => isPathWithinRoute(url.pathname, expectedPath),
        { timeout: 15_000 }
      );
    }
    await expectAnyLocatorVisible(getAnchorLocators(page, contract), {
      message: `${projectName} ${surface} surface exposes a visible anchor`,
      timeout: 15_000
    });
  } catch {
    throw new E2EContractError(
      "E2E_SURFACE_001",
      `Surface "${surface}" is declared available for project "${projectName}" but no anchor was visible.`
    );
  }
}

/** Returns the desktop app-menu button that opens or expands the Library. */
export function getDesktopLibraryMenuButton(page: Page): Locator {
  return page
    .getByTestId("leftnav-sidebar-toggle")
    .getByRole("button", { name: /^Library$/i })
    .first();
}

/** The collapsed Library panel keeps its outer element with no element children. */
async function isDesktopLibraryPanelCollapsed(page: Page): Promise<boolean> {
  const panel = page.locator(".leftnav .app-content > div:not(:has(> *))");
  return (await panel.count()) > 0;
}

/** Waits for Library and uses direct navigation when a collection dialog blocks the covered page's controls. */
async function uncoverLibraryPage(page: Page, route: string): Promise<void> {
  const base = page.getByTestId("base-page-layer");
  await expect(base).toHaveAttribute("data-layout-ready", "true");

  const coveredBase = base.and(page.locator("[inert], [inert] *"));
  if (
    (await coveredBase.count()) &&
    (await page.locator("#collection_create").isVisible())
  ) {
    await page.goto(route, { waitUntil: "domcontentloaded" });
    await expect(base).toHaveAttribute("data-layout-ready", "true");
    return;
  }

  const closeSheet = page.getByTestId("right-panel-sheet-close");
  if (await closeSheet.isVisible()) {
    await closeSheet.click();
    await expect(closeSheet).toBeHidden();
  }

  if (!(await coveredBase.count())) return;

  const minimizeButton = page
    .getByTestId("top-bar-close")
    .and(page.getByRole("button", { name: "Minimize", exact: true }));
  if (await minimizeButton.isVisible()) {
    await minimizeButton.click();
    await expect(minimizeButton).toBeHidden();
    if (!(await coveredBase.count())) return;
  }

  const libraryMenu = getDesktopLibraryMenuButton(page);
  const closeButton = page
    .getByTestId("top-bar-close")
    .and(page.getByRole("button", { name: "Close", exact: true }));
  if (await libraryMenu.isVisible()) {
    await libraryMenu.click({ timeout: 10_000 });
  } else if (await closeButton.isVisible()) {
    await closeButton.click({ timeout: 10_000 });
  } else {
    await page.goto(route, { waitUntil: "domcontentloaded" });
  }
  await expect(coveredBase).toHaveCount(0);
}

export async function navigateToSurface(
  page: Page,
  projectName: E2EProduct,
  surface: SurfaceKey
): Promise<void> {
  const contract = getSurfaceContract(projectName, surface);
  const sectionPath = contract.librarySectionPath;
  const sectionRoute = sectionPath && `${sectionPath}/all`;
  if (
    contract.reuseCurrentRoute &&
    contract.route &&
    isPageWithinRoute(page, contract.route)
  ) {
    await uncoverLibraryPage(page, sectionRoute || contract.route);
  }
  if (await getSurfaceVisibility(page, contract)) return;

  if (
    contract.route &&
    !(contract.reuseCurrentRoute && isPageWithinRoute(page, contract.route))
  ) {
    const entryRoute =
      sectionRoute && !(await getDesktopLibraryMenuButton(page).isVisible())
        ? sectionRoute
        : contract.route;
    await page.goto(entryRoute, { waitUntil: "domcontentloaded" });
    if (contract.reuseCurrentRoute) {
      await uncoverLibraryPage(page, sectionRoute || contract.route);
    }
    const routeVisible = await getSurfaceVisibility(page, contract);
    if (routeVisible) {
      return;
    }
  }
  const trigger = await getTriggerLocator(page, contract);
  if (trigger) {
    if (sectionPath) {
      if (await getSurfaceVisibility(page, contract)) return;
      const createCollection = page.locator("#collection_create");
      if (await createCollection.isVisible()) {
        await createCollection
          .getByRole("button", { name: /^Discard\b/i })
          .click();
        await expect(createCollection).toBeHidden();
      }
    }
    if (sectionPath && sectionRoute && !(await trigger.isVisible())) {
      const libraryMenu = getDesktopLibraryMenuButton(page);
      if (!(await trigger.isVisible()) && !(await libraryMenu.isVisible())) {
        if (!isPageWithinRoute(page, sectionPath)) {
          await page.goto(sectionRoute, {
            waitUntil: "domcontentloaded"
          });
        }
        return expectSurfaceVisible(page, projectName, surface);
      }
      if (await isDesktopLibraryPanelCollapsed(page)) {
        await libraryMenu.click({ timeout: 10_000 });
      }
    }
    await trigger.click({ timeout: 10_000 });
  } else if (!contract.route) {
    throw new E2EContractError(
      "E2E_SEL_001",
      `Surface "${surface}" for project "${projectName}" has neither route nor trigger contract.`
    );
  }
  await expectSurfaceVisible(page, projectName, surface);
}

async function getTriggerLocator(
  page: Page,
  contract: SurfaceContract
): Promise<Locator | null> {
  let trigger: Locator | null = null;
  if (contract.triggerTestId) {
    trigger = page.getByTestId(contract.triggerTestId);
  } else if (contract.triggerText) {
    const textLocator =
      typeof contract.triggerText === "string"
        ? page.getByText(contract.triggerText, { exact: true }).first()
        : page.getByText(contract.triggerText).first();
    const buttonLike = textLocator
      .locator("xpath=ancestor-or-self::button[1]")
      .first();
    trigger = (await buttonLike.count()) ? buttonLike : textLocator;
  } else if (contract.triggerRole) {
    const roles = [contract.triggerRole].flat();
    const name = contract.triggerName;
    trigger = roles
      .map((role) =>
        name ? page.getByRole(role, { name }) : page.getByRole(role)
      )
      .reduce((combined, locator) => combined.or(locator))
      .first();
  }
  if (!trigger) return null;
  return trigger;
}

async function getSurfaceVisibility(
  page: Page,
  contract: SurfaceContract
): Promise<boolean> {
  if (contract.route && !isPageWithinRoute(page, contract.route)) return false;
  const anchors = getAnchorLocators(page, contract);
  for (const anchor of anchors) {
    if (await anchor.isVisible().catch(() => false)) {
      return true;
    }
  }
  return false;
}

/** Checks whether the page is on the route or a descendant, ignoring query and hash. */
function isPageWithinRoute(page: Page, route: string): boolean {
  const currentUrl = new URL(page.url());
  return isPathWithinRoute(
    currentUrl.pathname,
    new URL(route, currentUrl).pathname
  );
}
