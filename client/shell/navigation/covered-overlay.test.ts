import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { page } = await vi.hoisted(async () => {
  const { writable } = await import("svelte/store");
  return { page: writable({ url: new URL("https://app.example.test/home") }) };
});

vi.mock("$app/stores", () => ({ page }));
vi.mock("@nucleum/shared-state/resources/action-renderer", () => ({
  requireActionRenderer: () => () => undefined
}));
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({ resolveAction: (action: string) => ({ action }) })
}));
vi.mock("@nucleum/shell/paint/ResourceResolver.svelte", () => ({ default: () => undefined }));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), toggleSearchParam: vi.fn() }
}));

import { Action } from "@nucleum/client/config/action.enum";
import NavigationLayout from "./NavigationLayout.svelte";

const empty = createRawSnippet(() => ({ render: () => "<span></span>" }));

async function openLayout(query: string) {
  page.set({ url: new URL(`https://app.example.test/home?${query}`) });
  const view = render(NavigationLayout, { topNav: empty, leftNav: empty, main: empty });
  await tick();
  return view;
}

describe("covered overlay layer", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn() }));
  });

  it("is marked only while a resource page covers it", async () => {
    const { getByTestId } = await openLayout("overlay=TODAY&page=task:test-1");
    expect(getByTestId("resource-record-surface")).toBeTruthy();
    expect(getByTestId("overlay-layer").hasAttribute("data-layer-covered")).toBe(true);
    expect(getByTestId("base-page-layer").hasAttribute("data-layer-covered")).toBe(true);
    expect(getByTestId("resource-record-surface").hasAttribute("data-layer-covered")).toBe(false);

    page.set({ url: new URL("https://app.example.test/home?overlay=TODAY") });
    await tick();
    expect(getByTestId("overlay-layer").hasAttribute("data-layer-covered")).toBe(false);
    expect(getByTestId("base-page-layer").hasAttribute("data-layer-covered")).toBe(true);

    page.set({ url: new URL("https://app.example.test/home") });
    await tick();
    expect(getByTestId("base-page-layer").hasAttribute("data-layer-covered")).toBe(false);
  });

  it("is not marked when the overlay is drawn above the page", async () => {
    const { getByTestId } = await openLayout(`overlay=${Action.NAVIGATOR}&page=task:test-1`);
    expect(getByTestId("resource-record-surface").getAttribute("aria-hidden")).toBe("true");
    expect(getByTestId("resource-record-surface").hasAttribute("data-layer-covered")).toBe(true);
    expect(getByTestId("overlay-layer").hasAttribute("data-layer-covered")).toBe(false);
  });
});
