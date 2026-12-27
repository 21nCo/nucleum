import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Theme } from "@21n/theme/appearance.type";
import {
  DEFAULT_TYPEFACE,
  resolveModeTypeface
} from "@nucleum/shared-state/appearance/appearance-mode";

let fonts: typeof import("./font-loader");
const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");

function installFontLoader(load: (font: string, text?: string) => Promise<unknown[]>) {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load } });
}

function fontLinks() {
  return [
    ...document.head.querySelectorAll<HTMLLinkElement>("link[data-featured-typeface]")
  ];
}

function makeView(markup: string, startupWindow?: AbortSignal) {
  const root = document.createElement("div");
  root.innerHTML = markup;
  document.body.appendChild(root);
  vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
    getClientRects: () => [new DOMRect(0, 0, 20, 20)]
  }));
  return { root: () => root, startupWindow };
}

beforeEach(async () => {
  installFontLoader(async () => [{}]);
  vi.resetModules();
  fonts = await import("./font-loader");
});

afterEach(() => {
  window.dispatchEvent(new Event("online"));
  for (const link of fontLinks()) link.remove();
  document.body.replaceChildren();
  if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
  else Reflect.deleteProperty(document, "fonts");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("featured typefaces", () => {
  it.each([
    [Theme.LIGHT, "Sora:wght@100..800"],
    [Theme.DARK, "Lexend:wght@100..900"]
  ])("requests only the shown family at %s startup", async (theme, family) => {
    const typeface = resolveModeTypeface(
      { typeface: "Sora", darkTypeface: "Lexend" },
      theme
    ) ?? DEFAULT_TYPEFACE;
    const ready = fonts.prepareTypeface(typeface);

    expect(fontLinks()).toHaveLength(1);
    const [link] = fontLinks();
    expect(link.href).toBe(
      `https://fonts.googleapis.com/css2?family=${family}&display=swap`
    );
    link.dispatchEvent(new Event("load"));
    await ready;
  });

  it("shares each request across previews and keeps Twenty One Native local", async () => {
    await fonts.prepareTypeface(DEFAULT_TYPEFACE);
    expect(fontLinks()).toHaveLength(0);

    fonts.requestTypeface("Inter");
    const ready = fonts.prepareTypeface("Inter");
    fonts.requestTypeface("Inter");
    fonts.requestTypeface("Sen");
    const [inter, sen] = fontLinks();

    expect(fontLinks()).toHaveLength(2);
    expect(inter.href).toContain("family=Inter:");
    expect(sen.href).toContain("family=Sen:");
    inter.dispatchEvent(new Event("load"));
    await ready;
  });

  it("releases the theme to its CSS fallback after a failed stylesheet", async () => {
    const ready = fonts.prepareTypeface("Sora");
    const [failed] = fontLinks();
    failed.dispatchEvent(new Event("error"));

    await ready;
    expect(fonts.requestTypeface("Sora")).toBeNull();
    expect(fontLinks()).toHaveLength(0);

    window.dispatchEvent(new Event("online"));
    expect(fontLinks()).toHaveLength(1);
    expect(fontLinks()[0]).not.toBe(failed);
  });

  it("waits for a slow stylesheet and reports failure when the request fails", async () => {
    vi.useFakeTimers();
    const ready = fonts.prepareTypeface("Sora");
    const settled = vi.fn();
    void ready.then(settled);

    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3500);
    expect(settled).not.toHaveBeenCalled();

    fontLinks()[0].dispatchEvent(new Event("error"));
    await expect(ready).resolves.toBe(false);
  });

  it("stops waiting when the selected typeface changes", async () => {
    const controller = new AbortController();
    const ready = fonts.prepareTypeface("Sora", controller.signal);

    controller.abort();
    await expect(ready).resolves.toBe(false);
  });

  it("waits for a separately downloaded title weight", async () => {
    let finishTitle!: (faces: unknown[]) => void;
    const title = new Promise<unknown[]>((resolve) => { finishTitle = resolve; });
    const load = vi.fn((font: string) =>
      font === 'normal 500 16px "Poppins"' ? title : Promise.resolve([{}])
    );
    installFontLoader(load);
    const view = makeView('<h1 style="font-weight:500">Title</h1>');
    const ready = fonts.prepareTypeface("Poppins", undefined, undefined, false, view);
    const onReady = vi.fn();
    void ready.then(onReady);

    fontLinks()[0].dispatchEvent(new Event("load"));
    await Promise.resolve();
    expect(load).toHaveBeenCalledWith('normal 500 16px "Poppins"', "Teilt");
    expect(onReady).not.toHaveBeenCalled();

    finishTitle([{}]);
    await expect(ready).resolves.toBe(true);
  });

  it("loads active Sen from the bundled variable face", async () => {
    const load = vi.fn(async (font: string) => font.includes('"Sen Variable"') ? [{}] : []);
    installFontLoader(load);

    await expect(fonts.prepareTypeface("Sen")).resolves.toBe(true);
    expect(fontLinks()).toHaveLength(0);
  });

  it("reports a successful replacement after the initial fallback", async () => {
    installFontLoader(async () => [{}]);
    const controller = new AbortController();
    let didRetry!: () => void;
    const retried = new Promise<void>((resolve) => { didRetry = resolve; });
    const ready = fonts.prepareTypeface("Sora", controller.signal, didRetry);

    fontLinks()[0].dispatchEvent(new Event("error"));
    await expect(ready).resolves.toBe(false);
    window.dispatchEvent(new Event("online"));
    await Promise.resolve();
    fontLinks()[0].dispatchEvent(new Event("load"));

    await retried;
    controller.abort();
  });

  it("waits for the subset used by the first view's glyphs", async () => {
    const title = "\u0417\u0430\u0434\u0447";
    let finishSubset!: (faces: unknown[]) => void;
    const subset = new Promise<unknown[]>((resolve) => { finishSubset = resolve; });
    const load = vi.fn((font: string, sample?: string) =>
      font === 'italic 500 16px "Noto Sans"' && sample === title
        ? subset
        : Promise.resolve([{}])
    );
    installFontLoader(load);
    const view = makeView(`<i style="font-style:italic;font-weight:500">${title}</i>`);
    const ready = fonts.prepareTypeface("Noto Sans", undefined, undefined, false, view);
    const settled = vi.fn();
    void ready.then(settled);
    fontLinks()[0].dispatchEvent(new Event("load"));
    await Promise.resolve();

    expect(load).toHaveBeenCalledWith('italic 500 16px "Noto Sans"', title);
    expect(settled).not.toHaveBeenCalled();
    finishSubset([{}]);
    await expect(ready).resolves.toBe(true);
  });

  it("samples late startup text and pairs each subset with its own style and weight", async () => {
    const text = "\u0928\u092e";
    const startup = new AbortController();
    const view = makeView('<h1 style="font-weight:700">Title</h1>', startup.signal);
    let finishTitle!: (faces: unknown[]) => void;
    const title = new Promise<unknown[]>((resolve) => { finishTitle = resolve; });
    let finishText!: (faces: unknown[]) => void;
    const lateText = new Promise<unknown[]>((resolve) => { finishText = resolve; });
    const load = vi.fn((font: string, sample?: string) => {
      if (font === 'normal 700 16px "Poppins"') return title;
      return sample === text && font === 'italic 400 16px "Poppins"' ? lateText : Promise.resolve([{}]);
    });
    installFontLoader(load);
    const ready = fonts.prepareTypeface("Poppins", undefined, undefined, false, view);
    const settled = vi.fn();
    void ready.then(settled);
    fontLinks()[0].dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('normal 700 16px "Poppins"', "Teilt"));
    expect(settled).not.toHaveBeenCalled();

    view.root().insertAdjacentHTML("beforeend", `<i style="font-style:italic">${text}</i>`);
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('italic 400 16px "Poppins"', text));
    expect(load.mock.calls.filter(([, sample]) => sample === text)).toHaveLength(1);
    finishTitle([{}]);
    expect(settled).not.toHaveBeenCalled();
    finishText([{}]);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    startup.abort();
    await expect(ready).resolves.toBe(true);
  });

  it("checks the weight of numbers that will switch from the grid fallback", async () => {
    const view = makeView(
      '<div style="font-family:system-ui"><span class="number-grid-size" style="font:500 12px Sen">27</span></div>'
    );
    const load = vi.fn(async () => [{}]);
    installFontLoader(load);
    const ready = fonts.prepareTypeface("Poppins", undefined, undefined, false, view);
    fontLinks()[0].dispatchEvent(new Event("load"));

    await expect(ready).resolves.toBe(true);
    expect(load).toHaveBeenCalledWith('normal 500 16px "Poppins"', "27");
  });

  it("samples a late input value and the placeholder of an empty textarea", async () => {
    vi.useFakeTimers();
    const title = "\u0410\u0411";
    const placeholder = "\u03b1\u03b2";
    const startup = new AbortController();
    const view = makeView(
      `<input style="font:italic 500 16px system-ui"><textarea placeholder="${placeholder}" style="font:400 16px system-ui"></textarea>`,
      startup.signal
    );
    view.root().style.fontFamily = "system-ui";
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue(
      [new DOMRect(0, 0, 20, 20)] as unknown as DOMRectList
    );
    const load = vi.fn(async () => [{}]);
    installFontLoader(load);
    const ready = fonts.prepareTypeface("Noto Sans", undefined, undefined, false, view);
    fontLinks()[0].dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(200);
    const input = view.root().querySelector("input")!;
    input.value = title;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(load).toHaveBeenCalledWith('normal 400 16px "Noto Sans"', placeholder);
    expect(load).toHaveBeenCalledWith('italic 500 16px "Noto Sans"', title);
    startup.abort();
    await expect(ready).resolves.toBe(true);
  });

  it.each(["before", "after"])("retries an extra weight when reconnect happens %s failure", async (when) => {
    const failedWeight = 'normal 500 16px "Poppins"';
    const load = vi.fn(async (font: string) => {
      if (font === failedWeight) throw new Error("Test weight failed");
      return [{}];
    });
    installFontLoader(load);
    const controller = new AbortController();
    const onRetry = vi.fn();
    const view = makeView('<h1 style="font-weight:500">Title</h1>');
    const ready = fonts.prepareTypeface("Poppins", controller.signal, onRetry, false, view);
    const [original] = fontLinks();
    original.dispatchEvent(new Event("load"));
    if (when === "before") window.dispatchEvent(new Event("online"));
    await expect(ready).resolves.toBe(false);
    if (when === "after") window.dispatchEvent(new Event("online"));

    const [replacement] = fontLinks();
    expect(replacement).not.toBe(original);
    load.mockResolvedValue([{}]);
    replacement.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(onRetry).toHaveBeenCalledOnce());
    controller.abort();
  });
});
