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

describe("ensureMaterialSymbolsFont when only the font file fails", () => {
  const loadFont = vi.fn<(font: string) => Promise<FontFace[]>>();

  /** Lets the stylesheet load and its font file fail. */
  async function failFontFile() {
    loadFont.mockRejectedValueOnce(new DOMException("Fake failure", "NetworkError"));
    fontLinks()[0].dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(fontLinks()).toHaveLength(0));
  }

  beforeEach(() => {
    loadFont.mockReset().mockResolvedValue([]);
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: loadFont } });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "fonts");
  });

  it("loads the font exactly once more when the browser comes online", async () => {
    font.ensureMaterialSymbolsFont();
    const [first] = fontLinks();
    await failFontFile();
    expect(loadFont).toHaveBeenCalledTimes(1);
    expect(loadFont).toHaveBeenCalledWith('24px "Material Symbols Rounded"');

    comeOnline();
    const links = fontLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).not.toBe(first);
    links[0].dispatchEvent(new Event("load"));
    expect(loadFont).toHaveBeenCalledTimes(2);

    await loadFont.mock.results[1].value;
    comeOnline();
    expect(fontLinks()).toEqual(links);
    expect(loadFont).toHaveBeenCalledTimes(2);
  });

  it("adds no request while it waits and waits again after a second failure", async () => {
    const listen = vi.spyOn(window, "addEventListener");
    const onlineListeners = () => listen.mock.calls.filter(([type]) => type === "online").length;

    font.ensureMaterialSymbolsFont();
    for (let failure = 1; failure <= 2; failure++) {
      await failFontFile();
      for (let call = 0; call < 3; call++) font.ensureMaterialSymbolsFont();
      expect(fontLinks()).toHaveLength(0);
      expect(loadFont).toHaveBeenCalledTimes(failure);
      expect(onlineListeners()).toBe(failure);

      comeOnline();
      expect(fontLinks()).toHaveLength(1);
    }
  });

  it("does not load the font for a link it did not add", () => {
    const existing = document.createElement("link");
    existing.rel = "stylesheet";
    existing.href = font.MATERIAL_SYMBOLS_FONT_URL;
    document.head.appendChild(existing);

    font.ensureMaterialSymbolsFont();
    existing.dispatchEvent(new Event("load"));
    comeOnline();
    expect(loadFont).not.toHaveBeenCalled();
    expect(fontLinks()).toEqual([existing]);
  });
});

describe("ensureMaterialSymbolsFont when the browser comes online during a request", () => {
  const loadFont = vi.fn<(font: string) => Promise<FontFace[]>>();

  /** Lets the stylesheet load and returns a way to fail its pending font file. */
  function startFontFile() {
    let failLoad = (_reason: DOMException) => {};
    loadFont.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failLoad = reject;
      })
    );
    const [link] = fontLinks();
    link.dispatchEvent(new Event("load"));
    return async () => {
      failLoad(new DOMException("Fake failure", "NetworkError"));
      await vi.waitFor(() => expect(link.isConnected).toBe(false));
    };
  }

  beforeEach(() => {
    loadFont.mockReset().mockResolvedValue([]);
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: loadFont } });
    font.ensureMaterialSymbolsFont();
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "fonts");
  });

  it("loads the font exactly once more when its pending load then fails", async () => {
    const failFontFile = startFontFile();
    comeOnline();
    expect(loadFont).toHaveBeenCalledTimes(1);
    await failFontFile();

    const links = fontLinks();
    expect(links).toHaveLength(1);
    links[0].dispatchEvent(new Event("load"));
    expect(loadFont).toHaveBeenCalledTimes(2);

    await loadFont.mock.results[1].value;
    comeOnline();
    expect(fontLinks()).toEqual(links);
    expect(loadFont).toHaveBeenCalledTimes(2);
  });

  it("counts a reconnect during the stylesheet when only the font file then fails", async () => {
    comeOnline();
    await startFontFile()();
    expect(fontLinks()).toHaveLength(1);
    expect(loadFont).toHaveBeenCalledTimes(1);
  });

  it("adds one link when the pending stylesheet then fails, and waits when that fails too", () => {
    const [first] = fontLinks();
    comeOnline();
    expect(fontLinks()).toEqual([first]);

    failLink();
    const links = fontLinks();
    expect(links).toHaveLength(1);
    expect(links[0]).not.toBe(first);

    failLink();
    expect(fontLinks()).toHaveLength(0);
    comeOnline();
    expect(fontLinks()).toHaveLength(1);
  });

  it("adds no request before the next reconnect when none came during the request", async () => {
    comeOnline();
    failLink();
    await startFontFile()();
    font.ensureMaterialSymbolsFont();
    expect(fontLinks()).toHaveLength(0);
    expect(loadFont).toHaveBeenCalledTimes(1);

    comeOnline();
    expect(fontLinks()).toHaveLength(1);
  });
});
