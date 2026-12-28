import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const { writable } = require("svelte/store") as typeof import("svelte/store");
  return {
    page: writable({ url: new URL("https://local.nucleum.app/cp") }),
    view: writable({ isConstrainedWidth: false, isPortrait: true }),
    docked: writable(false),
    toggleSearchParam: vi.fn(),
    gotoPath: vi.fn()
  };
});

vi.mock("$app/stores", () => ({ page: mocks.page }));
vi.mock("@21n/ui/environment/view.store", () => ({ default: mocks.view }));
vi.mock("@nucleum/shell/overlays/modal.store", () => ({
  default: { hide: vi.fn() }
}));
vi.mock("@nucleum/shell/overlays/portrait-dock", () => ({
  isPortraitMiniPlayerDocked: mocks.docked
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: {
    toggleSearchParam: mocks.toggleSearchParam,
    gotoPath: mocks.gotoPath
  }
}));
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    runAction: vi.fn(),
    resolveAction: (slug: string) => ({
      action: slug,
      label: slug,
      component: {}
    })
  })
}));
vi.mock("@nucleum/shared-state/product/surface-config-host", () => ({
  requireSurfaceProductConfig: () => ({
    settings: [{ section: "General", children: ["data-settings"] }]
  })
}));
vi.mock("@nucleum/shared-state/product/product-config-host", () => ({
  requireProductConfig: () => ({ homePath: "calendar", homePathPt: "home" })
}));
vi.mock("@nucleum/shared-state/resources/action-renderer", async () => {
  const { default: Stub } =
    await import("../../../tests/fixtures/components/ActionRendererStub.svelte");
  return { requireActionRenderer: () => Stub };
});
vi.mock(
  "@nucleum/surfaces/settings/SettingThumbnail.svelte",
  () => import("../../../tests/fixtures/components/SettingThumbnailStub.svelte")
);
vi.mock(
  "@nucleum/surfaces/account/profile/ProfileCPSection.svelte",
  () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/surfaces/settings/SettingsFooter.svelte",
  () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/surfaces/settings/sync/OfflineStatusIndicator.svelte",
  () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);
vi.mock(
  "@nucleum/shell/layers/ComponentEmbedLayer.svelte",
  () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);

import SettingsAsPage from "./asPage/SettingsAsPage.svelte";

const INDEX_URL = "https://local.nucleum.app/cp?returnTo=%2Fhome";
const SUBPAGE_URL = `${INDEX_URL}&setting=data-settings`;

/** Every layout state: where its Back control goes and what scrolls. */
const layouts = [
  {
    name: "narrow subpage",
    isConstrainedWidth: true,
    url: SUBPAGE_URL,
    back: "Back",
    scrollers: ["settings-subpage-scroll"],
    leavesSettings: false
  },
  {
    name: "narrow index",
    isConstrainedWidth: true,
    url: INDEX_URL,
    back: "Back from Settings",
    scrollers: ["settings-index-scroll"],
    leavesSettings: true
  },
  {
    name: "two columns",
    isConstrainedWidth: false,
    url: SUBPAGE_URL,
    back: "Settings",
    scrollers: ["settings-sidebar-list", "settings-detail-scroll"],
    leavesSettings: true
  }
];

/** The classes that make an element scroll; `flex-grow` does so in app.css. */
const SCROLLS = ["overflow-auto", "overflow-y-auto", "flex-grow"];

function scrollingAncestors(element: HTMLElement) {
  const found: HTMLElement[] = [];
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (SCROLLS.some((name) => node.classList.contains(name))) found.push(node);
  }
  return found;
}

describe("Settings Back controls stay reachable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.docked.set(false);
  });
  afterEach(() => cleanup());

  it.each(layouts)(
    "keeps Back outside the scrolling content: $name",
    async ({ isConstrainedWidth, url, back, scrollers, leavesSettings }) => {
      mocks.view.set({ isConstrainedWidth, isPortrait: true });
      mocks.page.set({ url: new URL(url) });
      const { getByRole, getByTestId } = render(SettingsAsPage);
      const control = getByRole("button", { name: back });

      for (const id of scrollers) {
        expect(SCROLLS.some((c) => getByTestId(id).classList.contains(c))).toBe(
          true
        );
        expect(getByTestId(id).contains(control)).toBe(false);
      }
      const headerRow =
        isConstrainedWidth && leavesSettings
          ? getByTestId("settings-index-scroll").previousElementSibling
          : control.parentElement;
      expect(headerRow?.contains(control)).toBe(true);
      expect(
        scrollingAncestors(control).filter((node) => node !== headerRow)
      ).toEqual([]);

      await fireEvent.click(control);
      if (leavesSettings) {
        expect(mocks.gotoPath).toHaveBeenCalledWith("/home");
        expect(mocks.toggleSearchParam).not.toHaveBeenCalled();
      } else {
        expect(mocks.toggleSearchParam).toHaveBeenCalledWith(["setting"]);
        expect(mocks.gotoPath).not.toHaveBeenCalled();
      }
    }
  );

  it.each([
    { name: "narrow index", isConstrainedWidth: true, back: "Back from Settings" },
    { name: "two columns", isConstrainedWidth: false, back: "Settings" }
  ])(
    "uses phone home for an external $name Back destination",
    async ({ isConstrainedWidth, back }) => {
      mocks.view.set({ isConstrainedWidth, isPortrait: true });
      const url = new URL(INDEX_URL);
      url.searchParams.set("returnTo", "https://outside.invalid/");
      mocks.page.set({ url });
      const { getByRole } = render(SettingsAsPage);

      await fireEvent.click(getByRole("button", { name: back }));

      expect(mocks.gotoPath.mock.calls).toEqual([["/home"]]);
    }
  );

  it.each([
    { isConstrainedWidth: true, scroller: "settings-index-scroll" },
    { isConstrainedWidth: false, scroller: "settings-sidebar-list" }
  ])(
    "reserves space beside floating Back when $scroller has a capped inset",
    ({ isConstrainedWidth, scroller }) => {
      mocks.docked.set(true);
      mocks.view.set({ isConstrainedWidth, isPortrait: true });
      mocks.page.set({ url: new URL(INDEX_URL) });
      const { getByTestId } = render(SettingsAsPage);
      const { paddingLeft, marginBottom } = getByTestId(scroller).style;

      expect(paddingLeft).toContain("11rem");
      expect(paddingLeft.replaceAll(" ", "")).toContain(
        marginBottom.replaceAll(" ", "")
      );
    }
  );

  it.each([
    { docked: false, clearance: "6rem" },
    { docked: true, clearance: "11rem" }
  ])(
    "reserves $clearance around the scrolling content when docked is $docked",
    ({ docked, clearance }) => {
      mocks.docked.set(docked);
      for (const { isConstrainedWidth, url, scrollers } of layouts) {
        mocks.view.set({ isConstrainedWidth, isPortrait: true });
        mocks.page.set({ url: new URL(url) });
        const { getByTestId } = render(SettingsAsPage);
        for (const id of scrollers) {
          const isList = /list|index/.test(id);
          const scroller = getByTestId(id);
          const reserved = isList
            ? scroller.style.marginBottom
            : (scroller.firstElementChild as HTMLElement).style.paddingBottom;
          expect(reserved).toContain(clearance);
        }
        cleanup();
      }
    }
  );
});
