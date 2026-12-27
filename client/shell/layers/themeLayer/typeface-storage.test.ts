import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LATIN_URL = "https://fonts.gstatic.com/s/sora/test/latin.woff2";
const GREEK_URL = "https://fonts.gstatic.com/s/sora/test/greek.woff2";
const SORA_CSS = [
  [GREEK_URL, "U+0370-03FF"],
  [LATIN_URL, "U+0000-00FF"]
].map(([url, range]) => `@font-face {
  font-family: 'Sora';
  font-style: normal;
  font-weight: 100 800;
  font-display: swap;
  src: url(${url}) format('woff2');
  unicode-range: ${range};
}`).join("\n");

class FakeFontFace {
  style: string;
  weight: string;
  unicodeRange: string;
  status = "loaded";
  load = vi.fn(async () => this);
  constructor(public family: string, _source: string, descriptors: FontFaceDescriptors) {
    this.style = descriptors.style ?? "normal";
    this.weight = descriptors.weight ?? "normal";
    this.unicodeRange = (descriptors.unicodeRange ?? "U+0-10FFFF").replace(/\b0+(?=\w)/g, "");
  }
}

function face(unicodeRange: string) {
  return new FakeFontFace('"Sora"', "", { style: "normal", weight: "100 800", unicodeRange });
}

let openStorage: ReturnType<typeof vi.fn>;
let files: Map<string, Response>;
let faces: FakeFontFace[];
let fontEvents: EventTarget;
let load: ReturnType<typeof vi.fn<(font: string) => Promise<unknown[]>>>;
let network: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
let fonts: typeof import("./font-loader");
const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");

function links() {
  return [...document.head.querySelectorAll<HTMLLinkElement>("link[data-featured-typeface]")];
}

function storedStyles() {
  return [...document.head.querySelectorAll<HTMLStyleElement>("style[data-stored-typeface]")];
}

async function startApp() {
  for (const element of [...links(), ...storedStyles()]) element.remove();
  vi.resetModules();
  fonts = await import("./font-loader");
}

async function downloadSora(signal?: AbortSignal) {
  const ready = fonts.prepareTypeface("Sora", signal);
  await vi.waitFor(() => expect(links()).toHaveLength(1));
  links()[0].dispatchEvent(new Event("load"));
  await expect(ready).resolves.toBe(true);
}

function holdFontFile(address: string) {
  const fetchFont = network.getMockImplementation()!;
  let finishFile!: (response: Response) => void;
  const file = new Promise<Response>((resolve) => { finishFile = resolve; });
  network.mockImplementation((url) => url === address ? file : fetchFont(url));
  return async () => finishFile(await fetchFont(address));
}

beforeEach(async () => {
  files = new Map();
  faces = [face("U+0-FF")];
  fontEvents = new EventTarget();
  load = vi.fn(async () => [{}]);
  network = vi.fn(async (url: string) =>
    new Response(url.includes("googleapis") ? SORA_CSS : `file ${url}`, {
      headers: { "Content-Type": url.includes("googleapis") ? "text/css" : "font/woff2" }
    })
  );
  const cache = {
    match: async (url: string) => {
      const file = files.get(url)?.clone();
      const type = file?.headers.get("Content-Type") ?? "";
      return file && Object.assign(file, {
        blob: async () => new Blob([await file.text()], { type })
      });
    },
    put: async (url: string, response: Response) => void files.set(url, response),
    add: async (url: string) => void files.set(url, await network(url))
  };
  openStorage = vi.fn(async () => cache);
  vi.stubGlobal("caches", { open: openStorage });
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("FontFace", FakeFontFace);
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(fontEvents, { load, [Symbol.iterator]: () => faces[Symbol.iterator]() })
  });
  await startApp();
});

afterEach(() => {
  for (const element of [...links(), ...storedStyles()]) element.remove();
  if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
  else Reflect.deleteProperty(document, "fonts");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.getElementById("ntheme")?.remove();
});

describe("stored typefaces", () => {
  it("reads the picked typeface from the browser at the second start without a request", async () => {
    await downloadSora();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
    expect(files.has(GREEK_URL)).toBe(false);

    await startApp();
    network.mockClear();
    load.mockClear();
    const unstored = face("U+370-3FF");
    unstored.status = "unloaded";
    faces.push(unstored);
    await expect(fonts.prepareTypeface("Sora", undefined, undefined, true, {
      root: () => undefined,
      startupWindow: new AbortController().signal
    })).resolves.toBe(true);
    fonts.requestTypeface("Sora");
    await Promise.resolve();

    expect(faces[0].load).toHaveBeenCalledOnce();
    expect(unstored.load).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(links()).toHaveLength(0);
    expect(network).not.toHaveBeenCalled();
    const [style] = storedStyles();
    expect(style.textContent).toContain("url(data:font/woff2;base64,");
    expect(style.textContent).not.toContain(LATIN_URL);
    expect(style.textContent).toContain(GREEK_URL);
  });

  it("keeps a face that loads later while the typeface is still selected", async () => {
    const selection = new AbortController();
    await downloadSora(selection.signal);
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));

    faces.push(face("U+370-3FF"));
    fontEvents.dispatchEvent(new Event("loadingdone"));
    await vi.waitFor(() => expect(files.has(GREEK_URL)).toBe(true));
    expect(network.mock.calls.filter(([url]) => url === LATIN_URL)).toHaveLength(1);
    selection.abort();
  });

  it("applies an active startup face while storage is still pending", async () => {
    const finishFile = holdFontFile(LATIN_URL);
    await downloadSora();
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(LATIN_URL));
    expect(files.has(LATIN_URL)).toBe(false);

    await finishFile();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
    await startApp();
    network.mockClear();
    await expect(fonts.prepareTypeface("Sora")).resolves.toBe(true);
    expect(storedStyles()).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  });

  it("keeps a newly loaded subset before applying a manually picked family", async () => {
    await downloadSora();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
    await startApp();
    load.mockImplementationOnce(async () => {
      faces.push(face("U+370-3FF"));
      return [{}];
    });
    const finishFile = holdFontFile(GREEK_URL);
    fonts.keepPickedTypeface("Sora");
    const applied = vi.fn();
    const ready = fonts.prepareTypeface("Sora").then(applied);
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(GREEK_URL));
    expect(applied).not.toHaveBeenCalled();

    await finishFile();
    await ready;
    expect(applied).toHaveBeenCalledWith(true);
    expect(files.has(GREEK_URL)).toBe(true);
  });

  it("downloads the typeface again when the stored copy does not load", async () => {
    await downloadSora();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));

    await startApp();
    let restored = 0;
    load.mockImplementationOnce(async () => {
      restored = storedStyles().length;
      throw new Error("Unreadable test font");
    });
    await downloadSora();
    expect(restored).toBe(1);
    expect(storedStyles()).toHaveLength(0);
  });

  it("keeps previews and typefaces on other sites' pages out of storage", async () => {
    fonts.requestTypeface("Inter");
    links()[0].dispatchEvent(new Event("load"));
    links()[0].remove();
    const ready = fonts.prepareTypeface("Sora", undefined, undefined, false);
    links()[0].dispatchEvent(new Event("load"));
    await expect(ready).resolves.toBe(true);
    await Promise.resolve();
    expect(openStorage).not.toHaveBeenCalled();
  });

  it("keeps storage disabled after a successful stylesheet retry", async () => {
    const selection = new AbortController();
    const onRetryReady = vi.fn();
    const ready = fonts.prepareTypeface("Sora", selection.signal, onRetryReady, false);
    links()[0].dispatchEvent(new Event("error"));
    await expect(ready).resolves.toBe(false);
    window.dispatchEvent(new Event("online"));
    await Promise.resolve();
    links()[0].dispatchEvent(new Event("load"));

    await vi.waitFor(() => expect(onRetryReady).toHaveBeenCalledOnce());
    expect(openStorage).not.toHaveBeenCalled();
    selection.abort();
  });

  it("stores an explicit pick without waiting for its theme to become active", async () => {
    const preview = fonts.requestTypeface("Sora");
    expect(openStorage).not.toHaveBeenCalled();

    fonts.keepPickedTypeface("Sora");
    await Promise.resolve();
    expect(load).not.toHaveBeenCalled();
    expect(links()).toEqual([preview]);
    preview?.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
  });

  it("keeps the displayed subset for an inactive pick after reconnect", async () => {
    const text = "\u03b1\u03b2";
    const root = document.createElement("div");
    root.id = "ntheme";
    root.textContent = text;
    document.body.appendChild(root);
    vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
      getClientRects: () => [new DOMRect(0, 0, 20, 20)]
    }));
    const loadText = vi.fn(async (_font: string, sample?: string) => {
      if (sample === text) faces.push(face("U+370-3FF"));
      return [{}];
    });
    Object.assign(document.fonts, { load: loadText });

    fonts.keepPickedTypeface("Sora");
    await vi.waitFor(() => expect(links()).toHaveLength(1));
    const [failed] = links();
    failed.dispatchEvent(new Event("error"));
    expect(files.has(GREEK_URL)).toBe(false);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(links()).toHaveLength(1));
    const [replacement] = links();
    expect(replacement).not.toBe(failed);
    Object.defineProperty(replacement, "sheet", { value: {} });
    replacement.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(files.has(GREEK_URL)).toBe(true));
    expect(loadText).toHaveBeenCalledWith('normal 350 16px "Sora"', text);
  });

  it("downloads the typeface when the browser refuses storage", async () => {
    vi.stubGlobal("caches", { open: () => Promise.reject(new Error("Storage refused")) });
    await downloadSora();
    expect(storedStyles()).toHaveLength(0);
  });
});
