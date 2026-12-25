import { fireEvent, render, waitFor } from "@testing-library/svelte";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi
} from "vitest";

const mocks = vi.hoisted(() => {
  const { writable } = require("svelte/store") as typeof import("svelte/store");
  window.matchMedia = (() => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as never;
  Element.prototype.animate = (() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
  Element.prototype.getAnimations = () => [];
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  return {
    view: writable({ isConstrainedWidth: false, isPortrait: false })
  };
});

vi.mock("@21n/ui/environment/view.store", () => ({ default: mocks.view }));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/resources/action-renderer", async () => {
  const stub =
    await import("../../../tests/fixtures/components/ActionRendererStub.svelte");
  return { requireActionRenderer: () => stub.default };
});
vi.mock(
  "@nucleum/shell/topNav/TrailLeftIndicator.svelte",
  () => import("../../../tests/fixtures/components/EmptyStub.svelte")
);

import { Placement } from "@21n/ui/elements/direction.enum";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";
import TopNav from "@nucleum/shell/topNav/TopNav.svelte";
import modalEvent, { configureOverlayHost, player } from "./modal.store";
import ModalLayer from "./ModalLayer.svelte";

const raisedHost = () =>
  document.querySelector<HTMLElement>('[data-testid="modal-raised-toasts"]');
const inRaised = (testId: string) =>
  raisedHost()?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
const modalShown = (path: string) =>
  document.querySelector(`[data-testid="modal-${path}"]`) !== null;

const DRAWER = "appearance-settings";
const HOST = '[data-testid="top-bar-toasts"]';
const TOP_BAR = '[data-testid="top-bar"]';

const hosts = () => document.querySelectorAll(HOST);

/** Waits out a frame, in which `TopNav` measures the room it has for toasts. */
const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

/** Toast hosts in `node` and its descendants. */
function hostsIn(node: Node) {
  if (!(node instanceof Element)) return [];
  return [
    ...(node.matches(HOST) ? [node] : []),
    ...node.querySelectorAll(HOST)
  ];
}

/**
 * Records, until `stop`, every toast host inserted at any depth and the number
 * of mounted hosts after each batch of changes. A test that fails before `stop`
 * still disconnects the observer when it finishes.
 */
function watchHosts() {
  const counts: number[] = [];
  const inserted: ("top bar" | "raised")[] = [];
  const record = (records: MutationRecord[]) => {
    if (!records.length) return;
    counts.push(hosts().length);
    for (const { addedNodes, target } of records)
      inserted.push(
        ...[...addedNodes]
          .flatMap(hostsIn)
          .map(() =>
            (target as Element).closest(TOP_BAR) ? "top bar" : "raised"
          )
      );
  };
  const observer = new MutationObserver(record);
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  return {
    counts,
    inserted,
    stop: () => {
      record(observer.takeRecords());
      observer.disconnect();
    }
  };
}

async function raiseTwoToasts() {
  toasts.pause([
    toasts.success("First copied"),
    toasts.success("Second copied")
  ]);
  await waitFor(() => expect(inRaised("top-bar-toast-count")).not.toBeNull());
}

async function openList() {
  await fireEvent.click(inRaised("top-bar-toast-count")!);
  await waitFor(() => expect(inRaised("top-bar-toast-list")).not.toBeNull());
}

describe("raised toasts in the modal layer", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    configureOverlayHost({
      onDismiss: vi.fn(),
      openFullscreen: vi.fn(),
      closeFullscreen: vi.fn(),
      resolvePlayer: vi.fn(() => "")
    });
    modalEvent.reset();
    player.reset();
    toasts.reset();
    mocks.view.set({ isConstrainedWidth: false, isPortrait: false });
  });

  afterEach(() => {
    modalEvent.reset();
    toasts.reset();
  });

  it("closes only the toast list on Escape and leaves the modal open", async () => {
    render(ModalLayer, { target: document.body });
    modalEvent.notify({ path: "settings", isShow: true });
    await raiseTwoToasts();
    await openList();

    inRaised("top-bar-toast-count")!.focus();
    await fireEvent.keyDown(inRaised("top-bar-toast-count")!, {
      key: "Escape"
    });

    await waitFor(() => expect(inRaised("top-bar-toast-list")).toBeNull());
    expect(modalShown("settings")).toBe(true);
    expect(raisedHost()).not.toBeNull();

    await fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(modalShown("settings")).toBe(false));
  });

  it("closes only the toast list on Escape over the right-side drawer", async () => {
    render(ModalLayer, { target: document.body });
    modalEvent.notify({ path: "settings", isShow: true });
    await raiseTwoToasts();
    modalEvent.notify({
      path: DRAWER,
      isShow: true,
      layout: { alignment: Placement.Right }
    });
    await waitFor(() => expect(modalShown(DRAWER)).toBe(true));
    await openList();

    await fireEvent.keyDown(inRaised("top-bar-toast-count")!, {
      key: "Escape"
    });

    await waitFor(() => expect(inRaised("top-bar-toast-list")).toBeNull());
    expect(modalShown(DRAWER)).toBe(true);
    expect(modalShown("settings")).toBe(true);
  });

  it("brings the raised toasts into the drawer's Tab cycle and lets their keys through", async () => {
    render(ModalLayer, { target: document.body });
    modalEvent.notify({
      path: DRAWER,
      isShow: true,
      layout: { alignment: Placement.Right }
    });
    toasts.pause([toasts.success("Link copied")]);
    await waitFor(() =>
      expect(inRaised("top-bar-toast-dismiss")).not.toBeNull()
    );
    const drawer = document.querySelector<HTMLElement>(
      `[data-testid="modal-${DRAWER}"]`
    )!;
    const toastText = inRaised("top-bar-toast-latest")!.querySelector(
      "button"
    )!;
    const dismiss = inRaised("top-bar-toast-dismiss")!;

    drawer.focus();
    await fireEvent.keyDown(drawer, { key: "Tab" });
    expect(document.activeElement).toBe(toastText);
    await fireEvent.keyDown(toastText, { key: "Tab" });
    expect(document.activeElement).toBe(dismiss);
    await fireEvent.keyDown(dismiss, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(toastText);

    expect(await fireEvent.keyDown(dismiss, { key: "Enter" })).toBe(true);
    expect(await fireEvent.keyDown(dismiss, { key: " " })).toBe(true);
  });

  it("stays usable and clear of a drawer opened over raised toasts", async () => {
    render(ModalLayer, { target: document.body });
    modalEvent.notify({ path: "settings", isShow: true });
    toasts.pause([toasts.success("Link copied")]);
    await waitFor(() => expect(raisedHost()).not.toBeNull());
    expect(raisedHost()!.className).toContain("right-0");

    modalEvent.notify({
      path: DRAWER,
      isShow: true,
      layout: { alignment: Placement.Right }
    });
    await waitFor(() =>
      expect(raisedHost()!.className).toContain("right-[28rem]")
    );
    expect(raisedHost()!.className).not.toContain("right-0");
    expect(raisedHost()!.closest("[inert]")).toBeNull();
    expect(inRaised("top-bar-toast-latest")?.closest("[inert]")).toBeNull();
  });

  it("spans the full width again once the drawer closes", async () => {
    render(ModalLayer, { target: document.body });
    modalEvent.notify({
      path: DRAWER,
      isShow: true,
      layout: { alignment: Placement.Right }
    });
    modalEvent.notify({ path: "settings", isShow: true });
    toasts.pause([toasts.success("Link copied")]);
    await waitFor(() =>
      expect(raisedHost()?.className).toContain("right-[28rem]")
    );

    modalEvent.hide(DRAWER);
    await waitFor(() => expect(raisedHost()!.className).toContain("right-0"));
  });

  describe.each([
    { width: 0, zone: "top-bar-actions-zone" },
    { width: 1200, zone: "top-bar-context-zone" }
  ])("with the real TopNav hosting toasts in $zone", ({ width, zone }) => {
    const topBarHost = () =>
      document.querySelector(`${TOP_BAR} [data-testid="${zone}"] ${HOST}`);

    beforeEach(async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
      configureProductConfigHost({
        appMenu: [],
        appMenuPt: [],
        homePath: "/",
        homePathPt: "/"
      });
      configureCommandHost({
        resolveAction: () => null,
        runAction: vi.fn(),
        runResourceAction: vi.fn()
      });
      render(TopNav, { target: document.body });
      render(ModalLayer, { target: document.body });
      await nextFrame();
    });

    afterEach(() => vi.restoreAllMocks());

    it("moves the only toast host out of the top bar while a modal is open and back on close", async () => {
      toasts.pause([toasts.success("Link copied")]);
      await waitFor(() => expect(topBarHost()).not.toBeNull());
      const watch = watchHosts();

      modalEvent.notify({ path: "settings", isShow: true });
      await waitFor(() => expect(inRaised("top-bar-toasts")).not.toBeNull());
      expect(hosts()).toHaveLength(1);
      modalEvent.hide("settings");
      await waitFor(() => expect(topBarHost()).not.toBeNull());
      expect(inRaised("top-bar-toasts")).toBeNull();
      watch.stop();

      expect(watch.inserted).toEqual(["raised", "top bar"]);
      expect(watch.counts.every((count) => count === 1)).toBe(true);
    });

    it("never mounts a top bar host for a toast shown over an open modal", async () => {
      modalEvent.notify({ path: "settings", isShow: true });
      await waitFor(() => expect(modalShown("settings")).toBe(true));
      const watch = watchHosts();

      toasts.pause([toasts.success("Link copied")]);
      await waitFor(() => expect(inRaised("top-bar-toasts")).not.toBeNull());
      watch.stop();

      expect(watch.inserted).toEqual(["raised"]);
      expect(hosts()).toHaveLength(1);
    });
  });
});
