import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import TopNav from "@nucleum/shell/topNav/TopNav.svelte";
import modalEvent, { configureOverlayHost } from "./modal.store";
import ModalLayer from "./ModalLayer.svelte";

const HOST = '[data-testid="top-bar-toasts"]';
const RAISED = '[data-testid="modal-raised-toasts"]';
const TOP_BAR = '[data-testid="top-bar"]';

const hosts = () => document.querySelectorAll(HOST);
const topBarHost = () => document.querySelector(`${TOP_BAR} ${HOST}`);
const raisedHost = () => document.querySelector(`${RAISED} ${HOST}`);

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
 * of mounted hosts after each batch of changes.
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
  return {
    counts,
    inserted,
    stop: () => {
      record(observer.takeRecords());
      observer.disconnect();
    }
  };
}

function showToast() {
  toasts.pause([toasts.success("Link copied")]);
}

describe("toast hand-off between TopNav and the modal layer", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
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
    configureOverlayHost({
      onDismiss: vi.fn(),
      openFullscreen: vi.fn(),
      closeFullscreen: vi.fn(),
      resolvePlayer: vi.fn(() => "")
    });
    modalEvent.reset();
    toasts.reset();
    render(TopNav, { target: document.body });
    render(ModalLayer, { target: document.body });
  });

  afterEach(() => {
    modalEvent.reset();
    toasts.reset();
  });

  it("moves the only toast host out of the top bar while a modal is open and back on close", async () => {
    showToast();
    await waitFor(() => expect(topBarHost()).not.toBeNull());
    const watch = watchHosts();

    modalEvent.notify({ path: "settings", isShow: true });
    await waitFor(() => expect(raisedHost()).not.toBeNull());
    expect(topBarHost()).toBeNull();
    modalEvent.hide("settings");
    await waitFor(() => expect(topBarHost()).not.toBeNull());
    expect(raisedHost()).toBeNull();
    watch.stop();

    expect(watch.inserted).toEqual(["raised", "top bar"]);
    expect(watch.counts.every((count) => count === 1)).toBe(true);
  });

  it("never mounts a top bar host for a toast shown over an open modal", async () => {
    modalEvent.notify({ path: "settings", isShow: true });
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="modal-settings"]')
      ).not.toBeNull()
    );
    const watch = watchHosts();

    showToast();
    await waitFor(() => expect(raisedHost()).not.toBeNull());
    watch.stop();

    expect(watch.inserted).toEqual(["raised"]);
    expect(hosts()).toHaveLength(1);
  });
});
