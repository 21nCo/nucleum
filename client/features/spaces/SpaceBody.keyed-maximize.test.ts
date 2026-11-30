import { render } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone,
  type ContextZonePane
} from "@nucleum/shell/topNav/contextZone/context-zone";

const mocks = vi.hoisted(() => ({
  /** Context key of the pane, as a pane scope provides it to its children. */
  paneKey: Symbol("test-pane"),
  keyedParams: [] as { isKeyed: boolean; isMaximizeShown?: boolean }[]
}));

vi.mock(
  "@nucleum/shell/topNav/contextZone/context-zone",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@nucleum/shell/topNav/contextZone/context-zone")
      >();
    const { getContext } = await import("svelte");
    return {
      ...actual,
      getContextZonePane: () =>
        getContext<ContextZonePane | undefined>(mocks.paneKey) ??
        actual.BASE_CONTEXT_ZONE_PANE
    };
  }
);
vi.mock("@nucleum/features/spaces/space.store", async () => {
  const { writable } = await import("svelte/store");
  return {
    ActiveSpaceStore: {
      resolve: (id: string) => {
        const subject = writable({ id, view: "sidenav" });
        return {
          subscribe: subject.subscribe,
          init: async () => undefined,
          setEditMode: () => undefined,
          setTitleEditing: () => undefined,
          updateView: () => undefined
        };
      }
    }
  };
});
vi.mock("@nucleum/features/spaces/space-page-menu", async () => {
  const actual =
    await vi.importActual<
      typeof import("@nucleum/features/spaces/space-page-menu")
    >("@nucleum/features/spaces/space-page-menu");
  return {
    ...actual,
    resolveKeyedSpacePageMenu: (space: unknown, params: { isKeyed: boolean }) => {
      mocks.keyedParams.push(params);
      return [];
    }
  };
});
vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return { toSvelteStore: () => readable({ data: [] }) };
});
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { space: { signal: () => undefined } }
}));
vi.mock("@nucleum/shell/navigation/app-menu.store", () => ({
  appMenuStore: {
    subscribe: (run: (value: unknown) => void) => {
      run({});
      return () => undefined;
    },
    isSpacePinned: () => false
  }
}));
vi.mock("@nucleum/features/spaces/SpaceHeader.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceSideNav.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceWall.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceTopBarTitle.svelte", () => ({
  default: () => {}
}));

import SpaceBody from "@nucleum/features/spaces/SpaceBody.svelte";
import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

describe("the space's keyed menu", () => {
  let release: (() => void)[] = [];

  beforeEach(() => {
    document.body.innerHTML = "";
    mocks.keyedParams = [];
    release.push(contextZone.host());
    release.push(contextZone.registerPane(BASE_CONTEXT_ZONE_PANE));
  });

  afterEach(() => {
    release.reverse().forEach((unregister) => unregister());
    release = [];
    contextZone.releasePane(BASE_CONTEXT_ZONE_PANE.id);
  });

  it("holds Maximize, so its Z letter runs as the top bar menu shows", async () => {
    const view = render(SpaceBody, {
      context: new Map<symbol, ContextZonePane>([
        [mocks.paneKey, BASE_CONTEXT_ZONE_PANE]
      ]),
      props: {
        spaceId: "space:page",
        ancestors: [],
        isEmbedded: false,
        onBack: () => undefined,
        onFocusSpace: () => undefined
      }
    });
    release.push(() => view.unmount());
    await settle();
    const active = get(contextActions.active);
    expect(active?.id).toBe("space:page");
    mocks.keyedParams = [];
    active?.resolve();
    expect(mocks.keyedParams).toEqual([
      expect.objectContaining({ isKeyed: true, isMaximizeShown: true })
    ]);
  });
});
