import { randomUUID } from "node:crypto";
import { encodeSpaceSegment, SPACE_FOCUS_PARAM } from "@nucleum/client/config/space-route";
import {
  isStaticE2EBuild,
  requireE2EProduct,
  resolveSurfaceContract
} from "../../config/e2e.config";
import { expect, test } from "../fixtures/e2e-test";
import { blockExternalAuthRequests } from "../memory/memory-test-helpers";
import { ensureInAppOnHome, getE2EAuthMode, runCommand } from "../utils/helpers";
import { expectSurfaceVisible } from "../utils/surface-contracts";

test("create a space, organize two resource types, rename and pin it, and retain everything after reload", async ({
  page,
  seed
}, testInfo) => {
  test.skip(isStaticE2EBuild, "Space fixtures require the Vite DataFn module");
  test.skip(getE2EAuthMode() !== "offline", "Space pinning requires an isolated account");
  test.setTimeout(120_000);
  await blockExternalAuthRequests(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await ensureInAppOnHome(page);
  const product = requireE2EProduct(testInfo.project.name);
  const hasNodes = Boolean(resolveSurfaceContract(product, "library.nodes"));
  const hasObjectives = Boolean(resolveSurfaceContract(product, "library.objectives"));
  const resourceTypes = hasNodes
    ? ["node", hasObjectives ? "objective" : "collection"] as const
    : ["objective", "space"] as const;
  const term = `space${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const initialName = `${term} workspace`;
  const renamedName = `${term} organized`;
  const records: { id: string; label: string }[] = [];
  for (const resource of resourceTypes) {
    const label = `${term} ${resource}`;
    if (resource === "node") records.push(await seed.memory.node({ label }));
    else if (resource === "objective") records.push(await seed.focus.objective({ label }));
    else if (resource === "collection") records.push(await seed.collections.collection({ label }));
    else records.push(await seed.spaces.space(label));
  }
  await seed.spaces.observeSpaceCreation();
  await runCommand(page, "Create a new space");
  const spaceId = await seed.spaces.waitForCreatedSpace();
  await expect(page).toHaveURL((url) => url.searchParams.get("page") === spaceId);
  const nameInput = page.getByTestId("space-top-bar-title-input");
  await expect(nameInput).toBeVisible();
  await nameInput.fill(initialName);
  await nameInput.press("Enter");
  const title = page.getByTestId("top-bar-page-title");
  await expect(title).toHaveText(initialName);
  const sideNav = page.getByTestId("space-sidenav");
  await expect(sideNav.getByText("No items yet", { exact: true })).toBeVisible();
  await sideNav.getByTestId("space-edit").click();
  const addPanel = sideNav.getByRole("region", { name: "Add to space", exact: true });
  const search = addPanel.getByTestId("space-item-picker-input");
  const items = sideNav.getByRole("navigation", { name: "Space items", exact: true });
  for (const record of records) {
    await search.fill(record.label);
    const result = addPanel.getByTestId("space-picker-result").filter({ hasText: record.label });
    await expect(result).toBeVisible();
    await result.click();
    await expect(items.getByRole("button", { name: record.label, exact: true })).toBeVisible();
    await expect(search).toHaveValue("");
  }
  await page.getByTestId("top-bar-edit-mode-close").click();
  await expect(addPanel).toBeHidden();
  await page.getByTestId("space-top-bar-space").click();
  await expect(title).toHaveText(initialName);

  const actions = page.getByTestId("space-actions-menu");
  await actions.click();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(nameInput).toBeVisible();
  await nameInput.fill(renamedName);
  await nameInput.press("Enter");
  await expect(title).toHaveText(renamedName);
  await actions.click();
  await page.getByRole("button", { name: "Pin to app menu", exact: true }).click();
  const pinned = page.getByTestId("app-menu-pinned-spaces").getByRole("button", { name: renamedName, exact: true });
  await expect(pinned).toBeVisible();
  await seed.spaces.waitForSavedPin(spaceId);

  const calendar = page.getByRole("button", { name: "Calendar", exact: true });
  await calendar.click();
  await expectSurfaceVisible(page, product, "calendar");
  await expect(sideNav).toBeHidden();
  await pinned.click();
  await expect(title).toHaveText(renamedName);
  await expect(pinned).toHaveAttribute("aria-current", "page");
  for (const record of records) {
    await expect(items.getByRole("button", { name: record.label, exact: true })).toBeVisible();
  }

  await calendar.click();
  await expectSurfaceVisible(page, product, "calendar");
  await expect(sideNav).toBeHidden();
  await page.reload();
  await expectSurfaceVisible(page, product, "calendar");
  await expect(pinned).toBeVisible();
  await expect(sideNav).toBeHidden();
  await expect(pinned).not.toHaveAttribute("aria-current", "page");
  await pinned.click();
  await expect(title).toHaveText(renamedName);
  await expect(pinned).toHaveAttribute("aria-current", "page");
  for (const record of records) {
    await expect(items.getByRole("button", { name: record.label, exact: true })).toBeVisible();
  }
  const childSpace = records.find(({ id }) => id.startsWith("space:"));
  if (childSpace) {
    await items.getByRole("button", { name: childSpace.label, exact: true }).click();
    await expect(page.getByTestId("space-top-bar-focused")).toHaveText(childSpace.label);
    const focusParam = `${spaceId.slice(-5)}-${SPACE_FOCUS_PARAM}`;
    await expect(page).toHaveURL(
      (url) => url.searchParams.get(focusParam) === encodeSpaceSegment(childSpace.id)
    );
  }
});
