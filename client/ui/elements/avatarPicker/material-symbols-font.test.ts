import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FontModule = typeof import("./material-symbols-font");

let font: FontModule;

/** Every stylesheet link for the font address, whoever added it. */
function fontLinks() {
  return [...document.querySelectorAll<HTMLLinkElement>("link")].filter(
    (link) => link.getAttribute("href") === font.MATERIAL_SYMBOLS_FONT_URL
  );
}

function failLink() {
  fontLinks()[0].dispatchEvent(new Event("error"));
}

function comeOnline() {
  window.dispatchEvent(new Event("online"));
}

beforeEach(async () => {
  vi.resetModules();
  document.head.replaceChildren();
  font = await import("./material-symbols-font");
});

afterEach(() => {
  comeOnline();
  document.head.replaceChildren();
  vi.restoreAllMocks();
});

describe("ensureMaterialSymbolsFont", () => {
  it("removes a failed link and adds one like it when the browser comes online", () => {
    font.ensureMaterialSymbolsFont();
    const [first] = fontLinks();
    expect(first.dataset.materialSymbols).toBe("");

    failLink();
    expect(fontLinks()).toHaveLength(0);

    comeOnline();
    const links = fontLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).not.toBe(first);
    expect(links[0].rel).toBe("stylesheet");
    expect(links[0].dataset.materialSymbols).toBe("");
  });

  it("adds no link while it waits and waits again after a second failure", () => {
    const listen = vi.spyOn(window, "addEventListener");
    const onlineListeners = () => listen.mock.calls.filter(([type]) => type === "online").length;

    font.ensureMaterialSymbolsFont();
    failLink();
    for (let call = 0; call < 3; call++) font.ensureMaterialSymbolsFont();
    expect(fontLinks()).toHaveLength(0);
    expect(onlineListeners()).toBe(1);

    comeOnline();
    expect(fontLinks()).toHaveLength(1);
    failLink();
    for (let call = 0; call < 3; call++) font.ensureMaterialSymbolsFont();
    expect(fontLinks()).toHaveLength(0);
    expect(onlineListeners()).toBe(2);

    comeOnline();
    expect(fontLinks()).toHaveLength(1);
    comeOnline();
    expect(fontLinks()).toHaveLength(1);
    expect(onlineListeners()).toBe(2);
  });

  it("adds nothing when the browser comes online after a successful load", () => {
    font.ensureMaterialSymbolsFont();
    const [link] = fontLinks();
    link.dispatchEvent(new Event("load"));

    comeOnline();
    font.ensureMaterialSymbolsFont();
    expect(fontLinks()).toEqual([link]);
  });

  it("leaves a link it did not add as it is", () => {
    const existing = document.createElement("link");
    existing.rel = "stylesheet";
    existing.href = font.MATERIAL_SYMBOLS_FONT_URL;
    document.head.appendChild(existing);

    font.ensureMaterialSymbolsFont();
    failLink();
    comeOnline();
    expect(fontLinks()).toEqual([existing]);
    expect(existing.dataset.materialSymbols).toBeUndefined();
  });
});
