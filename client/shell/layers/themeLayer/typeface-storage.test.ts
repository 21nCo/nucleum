import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LATIN_URL = "https://fonts.gstatic.com/s/sora/test/latin.woff2";
const GREEK_URL = "https://fonts.gstatic.com/s/sora/test/greek.woff2";
const CYRILLIC_URL = "https://fonts.gstatic.com/s/sora/test/cyrillic.woff2";
const SORA_CSS = [
  [CYRILLIC_URL, "U+0400-04FF"],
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
let network: ReturnType<typeof vi.fn<(url: string, options?: RequestInit) => Promise<Response>>>;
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
  network.mockImplementation((url, options) => url === address ? file : fetchFont(url, options));
  return async () => finishFile(await fetchFont(address));
}

beforeEach(async () => {
  files = new Map();
  faces = [face("U+0-FF")];
  fontEvents = new EventTarget();
  load = vi.fn(async () => [{}]);
  network = vi.fn(async (url: string, _options?: RequestInit) =>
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
    add: async (request: Request) =>
      void files.set(request.url, await network(request.url, { cache: request.cache }))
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
  it.each([
    ["no other layer", ""],
    ["a busy inert layer", '<div inert><p aria-busy="true"></p></div>'],
    ["a busy hidden layer", '<div hidden><p aria-busy="true"></p></div>'],
    ["a busy covered layer", '<div data-layer-covered><p aria-busy="true"></p></div>']
  ])("waits only for the visible loading page with %s", async (_name, otherLayer) => {
    await downloadSora();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
    await startApp();
    const root = document.createElement("div");
    root.id = "ntheme";
    root.innerHTML = `${otherLayer}<section data-layout-ready="true" aria-busy="true"></section>`;
    document.body.appendChild(root);
    const startup = new AbortController();
    const revealed = vi.fn();
    const result = fonts.prepareTypeface("Sora", undefined, undefined, true, {
      root: () => root,
      startupWindow: startup.signal
    }).then(revealed);

    await vi.waitFor(() => expect(faces[0].load).toHaveBeenCalled());
    expect(revealed).not.toHaveBeenCalled();
    root.querySelector("section")!.setAttribute("aria-busy", "false");
    await result;

    expect(revealed).toHaveBeenCalledExactlyOnceWith(true);
    expect(startup.signal.aborted).toBe(false);
  });

  it("waits for the active cache write when a failed pick is retried", async () => {
    const finishFile = holdFontFile(LATIN_URL);
    const first = fonts.keepPickedTypeface("Sora");
    await vi.waitFor(() => expect(links()).toHaveLength(1));
    const [failed] = links();
    failed.dispatchEvent(new Event("error"));
    await first;

    window.dispatchEvent(new Event("online"));
    const [replacement] = links();
    expect(replacement).not.toBe(failed);
    Object.defineProperty(replacement, "sheet", { value: {} });
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(LATIN_URL, { cache: "force-cache" }));

    const pickAgain = fonts.keepPickedTypeface("Sora");
    expect(pickAgain).toBeInstanceOf(Promise);
    expect(pickAgain).not.toBe(first);
    const confirmed = vi.fn();
    void pickAgain?.then(confirmed);
    await Promise.resolve();
    expect(confirmed).not.toHaveBeenCalled();

    await finishFile();
    await pickAgain;
    expect(confirmed).toHaveBeenCalledOnce();
    expect(files.has(LATIN_URL)).toBe(true);
  });

  it("settles a pick when preparing its stylesheet throws", async () => {
    vi.spyOn(document.head, "querySelector").mockImplementationOnce(() => {
      throw new Error("Test stylesheet lookup failed");
    });
    const picked = fonts.keepPickedTypeface("Sora");
    await expect(picked).resolves.toBeUndefined();
    const next = fonts.keepPickedTypeface("Sora");
    expect(next).not.toBe(picked);
    await vi.waitFor(() => expect(links()).toHaveLength(1));
    links()[0].dispatchEvent(new Event("load"));
    await next;
    expect(files.has(LATIN_URL)).toBe(true);
  });

  it("keeps a pick pending for as long as its files are being written", async () => {
    vi.useFakeTimers();
    try {
      const finishFile = holdFontFile(LATIN_URL);
      const preview = fonts.requestTypeface("Sora")!;
      const confirmed = vi.fn();
      const pick = fonts.keepPickedTypeface("Sora")?.then(confirmed);
      await vi.advanceTimersByTimeAsync(0);
      preview.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(600_000);
      expect(network).toHaveBeenCalledWith(LATIN_URL, { cache: "force-cache" });
      expect(files.has(LATIN_URL)).toBe(false);
      expect(confirmed).not.toHaveBeenCalled();

      await finishFile();
      await pick;
      expect(files.has(LATIN_URL)).toBe(true);
      expect(confirmed).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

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

  it.each(["covered", "arrives", "deadline", "offline"])(
    "keeps the restored face when the startup title is %s",
    async (outcome) => {
      await downloadSora();
      await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
      await startApp();
      network.mockClear();

      const text = outcome === "covered" ? "Title" : "\u0417\u0430\u0434\u0430\u0447\u0430";
      const root = document.createElement("div");
      root.id = "ntheme";
      root.textContent = text;
      document.body.appendChild(root);
      vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
        getClientRects: () => [new DOMRect(0, 0, 20, 20)]
      }));

      let finishSubset!: (faces: unknown[]) => void;
      const subset = new Promise<unknown[]>((resolve) => { finishSubset = resolve; });
      const sample = vi.fn(() => outcome === "covered"
        ? Promise.resolve([faces[0]])
        : outcome === "offline" ? Promise.reject(new Error("Test offline")) : subset);
      Object.assign(document.fonts, { load: sample });
      const startup = new AbortController();
      const applied = vi.fn();
      const ready = fonts.prepareTypeface("Sora", undefined, undefined, true, {
        root: () => root,
        startupWindow: startup.signal
      }).then(applied);
      await vi.waitFor(() => expect(sample).toHaveBeenCalledWith(
        'normal 350 16px "Sora"', outcome === "covered" ? "Teilt" : "\u0417\u0430\u0434\u0447"
      ));
      if (outcome === "arrives" || outcome === "deadline") {
        expect(applied).not.toHaveBeenCalled();
        if (outcome === "arrives") finishSubset([{}]);
        else startup.abort();
      }
      await ready;

      expect(applied).toHaveBeenCalledWith(true);
      expect(storedStyles()).toHaveLength(1);
      expect(links()).toHaveLength(0);
      expect(network).not.toHaveBeenCalled();
      expect(startup.signal.aborted).toBe(outcome === "deadline");
    }
  );

  it.each(["covered", "arrives", "deadline", "offline"])(
    "samples the routed title after restoring Latin when the title is %s",
    async (outcome) => {
      await downloadSora();
      await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
      await startApp();
      const root = document.createElement("div");
      root.id = "ntheme";
      root.innerHTML = '<span>Home</span><section data-first-view-pending></section>';
      document.body.appendChild(root);
      vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
        getClientRects: () => [new DOMRect(0, 0, 20, 20)]
      }));

      const late = "\u0417\u0430\u0434\u0430\u0447\u0430";
      let release!: (matching: unknown[]) => void;
      const subset = new Promise<unknown[]>((resolve) => { release = resolve; });
      const sample = vi.fn(async (_format: string, text?: string) => {
        if (!text?.includes("\u0417")) return [faces[0]];
        if (outcome === "offline") throw new TypeError("Offline");
        return subset;
      });
      Object.assign(document.fonts, { load: sample });
      const startup = new AbortController();
      const settled = vi.fn();
      const result = fonts.prepareTypeface("Sora", undefined, undefined, true, {
        root: () => root,
        startupWindow: startup.signal
      }).then(settled);
      await vi.waitFor(() => expect(sample).toHaveBeenCalledWith('normal 400 16px "Sora"', "Hemo"));
      expect(settled).not.toHaveBeenCalled();

      const route = root.querySelector("section")!;
      route.textContent = outcome === "covered" ? "Title" : late;
      route.removeAttribute("data-first-view-pending");
      if (outcome !== "covered") {
        await vi.waitFor(() => expect(sample).toHaveBeenCalledWith(
          'normal 400 16px "Sora"', "Hemo\u0417\u0430\u0434\u0447"
        ));
      }
      if (outcome === "arrives" || outcome === "deadline") {
        expect(settled).not.toHaveBeenCalled();
        if (outcome === "arrives") release([{}]);
        else startup.abort();
      }

      await result;
      expect(settled).toHaveBeenCalledExactlyOnceWith(true);
      expect(startup.signal.aborted).toBe(outcome === "deadline");
      expect(storedStyles()).toHaveLength(1);
      expect(links()).toHaveLength(0);
    }
  );

  it.each([
    ["mounts under the open page", true],
    ["is covered while its file is loading", false]
  ])("does not wait for covered text that %s", async (_name, startsCovered) => {
    await downloadSora();
    await vi.waitFor(() => expect(files.has(LATIN_URL)).toBe(true));
    await startApp();
    const root = document.createElement("div");
    root.id = "ntheme";
    root.innerHTML = '<div id="below"></div><section data-first-view-pending>Title</section>';
    document.body.appendChild(root);
    const below = root.querySelector("#below")!;
    below.toggleAttribute("data-layer-covered", startsCovered);
    vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
      getClientRects: () => [new DOMRect(0, 0, 20, 20)]
    }));
    const stalled = Object.assign(face("U+0400-04FF"), {
      status: "loading",
      load: vi.fn(() => new Promise<never>(() => {}))
    });
    const sample = vi.fn(async (_format: string, text?: string) => {
      if (!text?.includes("\u0417")) return [faces[0]];
      faces.push(stalled);
      return new Promise<never>(() => {});
    });
    Object.assign(document.fonts, { load: sample });
    const startup = new AbortController();
    const revealed = vi.fn();
    const result = fonts.prepareTypeface("Sora", undefined, undefined, true, {
      root: () => root,
      startupWindow: startup.signal
    }).then(revealed);
    await vi.waitFor(() => expect(sample).toHaveBeenCalled());

    below.innerHTML = '<p>\u0417</p><input value="\u0417">';
    if (!startsCovered) {
      await vi.waitFor(() => expect(faces).toContain(stalled));
      below.toggleAttribute("data-layer-covered", true);
    }
    root.querySelector("section")!.removeAttribute("data-first-view-pending");
    await result;

    expect(revealed).toHaveBeenCalledExactlyOnceWith(true);
    expect(startup.signal.aborted).toBe(false);
    expect(faces.includes(stalled)).toBe(!startsCovered);
  });

  it("applies an active startup face while storage is still pending", async () => {
    const finishFile = holdFontFile(LATIN_URL);
    await downloadSora();
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(LATIN_URL, { cache: "force-cache" }));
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
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(GREEK_URL, { cache: "force-cache" }));
    expect(applied).not.toHaveBeenCalled();

    await finishFile();
    await ready;
    expect(applied).toHaveBeenCalledWith(true);
    expect(files.has(GREEK_URL)).toBe(true);
  });

  it("applies an explicit pick after its files are stored even when storage is slow", async () => {
    vi.useFakeTimers();
    try {
      const finishFile = holdFontFile(LATIN_URL);
      const preview = fonts.requestTypeface("Sora")!;
      fonts.keepPickedTypeface("Sora");
      const applied = vi.fn();
      const ready = fonts.prepareTypeface("Sora").then(applied);
      await vi.advanceTimersByTimeAsync(0);
      preview.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(2500);

      expect(network).toHaveBeenCalledWith(preview.href, { cache: "force-cache" });
      expect(network).toHaveBeenCalledWith(LATIN_URL, { cache: "force-cache" });
      expect(applied).not.toHaveBeenCalled();
      await finishFile();
      await ready;
      expect(applied).toHaveBeenCalledWith(true);

      vi.useRealTimers();
      await startApp();
      network.mockClear();
      await expect(fonts.prepareTypeface("Sora")).resolves.toBe(true);
      expect(storedStyles()).toHaveLength(1);
      expect(network).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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

  it("applies an explicit pick when writing the downloaded files fails", async () => {
    const fetchFont = network.getMockImplementation()!;
    network.mockImplementation((url, options) => url === LATIN_URL
      ? Promise.reject(new Error("Test storage write refused"))
      : fetchFont(url, options));
    const preview = fonts.requestTypeface("Sora")!;
    fonts.keepPickedTypeface("Sora");
    const ready = fonts.prepareTypeface("Sora");
    await Promise.resolve();
    preview.dispatchEvent(new Event("load"));
    await expect(ready).resolves.toBe(true);
    expect(files.has(LATIN_URL)).toBe(false);
  });
});

describe("startup with a face that was never kept", () => {
  const regular = "https://fonts.gstatic.com/s/poppins/test/400-latin.woff2";
  const bold = "https://fonts.gstatic.com/s/poppins/test/700-latin.woff2";
  const boldExtended = "https://fonts.gstatic.com/s/poppins/test/700-latin-ext.woff2";
  const medium = "https://fonts.gstatic.com/s/poppins/test/500-latin.woff2";
  const extraBold = "https://fonts.gstatic.com/s/poppins/test/800-latin.woff2";
  const css = [
    [regular, "400", "U+0000-00FF"],
    [medium, "500", "U+0000-00FF"],
    [extraBold, "800", "U+0000-00FF"],
    [boldExtended, "700", "U+0100-02BA"],
    [bold, "700", "U+0000-00FF"]
  ].map(([url, weight, range]) => `@font-face {
    font-family: 'Poppins'; font-style: normal; font-weight: ${weight};
    src: url(${url}) format('woff2'); unicode-range: ${range};
  }`).join("\n");
  let boldFace: FakeFontFace;
  let settleBold: (status: "loaded" | "error") => void;

  function poppinsFace(weight: string, unicodeRange: string, status: string) {
    const added = new FakeFontFace("Poppins", "", { weight, unicodeRange });
    added.status = status;
    faces.push(added);
    return added;
  }

  function rules() {
    return storedStyles().flatMap(({ sheet }) => [...sheet!.cssRules].map(({ cssText }) => cssText));
  }

  function boldRules() {
    return rules().filter((text) => /font-weight: 700/.test(text));
  }

  async function startWithBoldLabel() {
    const root = document.createElement("div");
    root.id = "ntheme";
    root.innerHTML = '<b style="font-weight:700">Label</b>';
    document.body.appendChild(root);
    const startup = new AbortController();
    const applied = vi.fn();
    const ready = fonts.prepareTypeface("Poppins", undefined, undefined, true, {
      root: () => root,
      startupWindow: startup.signal
    }).then(applied);
    await vi.waitFor(() => expect(boldFace.status).toBe("loading"));
    expect(boldRules()).toHaveLength(2);
    expect(applied).not.toHaveBeenCalled();
    return { startup, applied, ready };
  }

  beforeEach(() => {
    const respond = network.getMockImplementation()!;
    network.mockImplementation(async (url, options) => url.includes("googleapis")
      ? new Response(css, { headers: { "Content-Type": "text/css" } })
      : respond(url, options));
    const address = "https://fonts.googleapis.com/css2?family=Poppins:ital,wght@0,100;0,200;0,300;0,400;0,500;0,600;0,700;0,800;0,900;1,100;1,200;1,300;1,400;1,500;1,600;1,700;1,800;1,900&display=swap";
    files.set(address, new Response(css, { headers: { "Content-Type": "text/css" } }));
    files.set(regular, new Response("regular", { headers: { "Content-Type": "font/woff2" } }));
    faces = [];
    poppinsFace("400", "U+0-FF", "loaded");
    poppinsFace("800", "U+0-FF", "unloaded");
    poppinsFace("700", "U+100-2BA", "unloaded");
    boldFace = poppinsFace("700", "U+0-FF", "unloaded");
    const loading = new Promise<unknown[]>((resolve, reject) => {
      settleBold = (status) => {
        boldFace.status = status;
        if (status === "loaded") resolve([boldFace]);
        else reject(new Error("Test font failed"));
      };
    });
    load.mockImplementation((font) => {
      if (!font.includes(" 700 ") || !boldRules().length) return Promise.resolve([faces[0]]);
      if (boldFace.status === "unloaded") boldFace.status = "loading";
      return loading;
    });
    vi.spyOn(document, "createRange").mockImplementation(() => Object.assign(new Range(), {
      getClientRects: () => [new DOMRect(0, 0, 20, 20)]
    }));
  });

  it("leaves the late bold file out of this start and keeps it for the next one", async () => {
    const { startup, applied, ready } = await startWithBoldLabel();
    startup.abort();
    await ready;
    expect(applied).toHaveBeenCalledWith(true);
    expect(boldRules()).toEqual([]);
    expect(rules()).toHaveLength(1);
    await vi.waitFor(() => expect(files.has(bold)).toBe(true));
    expect(files.has(boldExtended)).toBe(false);
    expect(files.has(extraBold)).toBe(false);

    settleBold("loaded");
    fontEvents.dispatchEvent(new Event("loadingdone"));
    await Promise.resolve();
    expect(boldRules()).toEqual([]);

    await startApp();
    await expect(fonts.prepareTypeface("Poppins", undefined, undefined, true, {
      root: () => undefined,
      startupWindow: new AbortController().signal
    })).resolves.toBe(true);
    expect(storedStyles()[0].textContent).not.toContain(bold);
  });

  it("uses the bold file from the first view when it arrives within the wait", async () => {
    const { startup, applied, ready } = await startWithBoldLabel();
    settleBold("loaded");
    await ready;
    expect(startup.signal.aborted).toBe(false);
    expect(applied).toHaveBeenCalledWith(true);
    expect(boldRules()).toHaveLength(2);
    await vi.waitFor(() => expect(files.has(bold)).toBe(true));
  });

  it("keeps a second file that arrived in time when the bold one is left out", async () => {
    const add = vi.fn();
    Object.assign(document.fonts, { add });
    const mediumFace = poppinsFace("500", "U+0-FF", "loaded");
    const { startup, ready } = await startWithBoldLabel();
    startup.abort();
    await ready;
    expect(boldRules()).toEqual([]);
    expect(rules()).toHaveLength(2);
    expect(rules()[1]).toMatch(/font-weight: 500/);
    expect(add).toHaveBeenCalledExactlyOnceWith(mediumFace);
  });

  it.each(["failed", "offline"])("shows the kept font without an error when the bold file is %s", async (outcome) => {
    const respond = network.getMockImplementation()!;
    network.mockImplementation((url, options) => {
      if (url !== bold) return respond(url, options);
      return outcome === "offline"
        ? Promise.reject(new TypeError("Test offline"))
        : Promise.reject(new Error("Test font failed"));
    });
    const { applied, ready } = await startWithBoldLabel();
    settleBold("error");
    await ready;
    expect(applied).toHaveBeenCalledWith(true);
    expect(boldRules()).toEqual([]);
    expect(rules()).toHaveLength(1);
    await vi.waitFor(() => expect(network).toHaveBeenCalledWith(bold, { cache: "force-cache" }));
    expect(files.has(bold)).toBe(false);
  });

  it("waits for a file that can still arrive after another one failed", async () => {
    const mediumFace = poppinsFace("500", "U+0-FF", "loading");
    let arrive!: () => void;
    mediumFace.load = vi.fn(() => new Promise<typeof mediumFace>((resolve) => {
      arrive = () => {
        mediumFace.status = "loaded";
        resolve(mediumFace);
      };
    }));
    Object.assign(document.fonts, { add: vi.fn() });
    const { startup, applied, ready } = await startWithBoldLabel();
    settleBold("error");
    await vi.waitFor(() => expect(mediumFace.load).toHaveBeenCalledOnce());
    expect(applied).not.toHaveBeenCalled();
    arrive();
    await ready;
    expect(startup.signal.aborted).toBe(false);
    expect(boldRules()).toEqual([]);
    expect(rules().some((text) => /font-weight: 500/.test(text))).toBe(true);
  });

  it("leaves the app's font alone when the focus player window prepares it", async () => {
    const { startup, ready } = await startWithBoldLabel();
    startup.abort();
    await ready;
    const [style] = storedStyles();
    await expect(fonts.prepareTypeface("Poppins", undefined, undefined, false)).resolves.toBe(true);
    expect(storedStyles()).toEqual([style]);
    expect(boldRules()).toEqual([]);
  });

  it("brings the bold file back when the font is chosen again after such a start", async () => {
    const { startup, ready } = await startWithBoldLabel();
    startup.abort();
    await ready;
    await vi.waitFor(() => expect(files.has(bold)).toBe(true));
    const [first] = storedStyles();

    settleBold("loaded");
    load.mockClear();
    await expect(fonts.prepareTypeface("Poppins", undefined, undefined, true, {
      root: () => document.getElementById("ntheme")!
    })).resolves.toBe(true);
    expect(storedStyles()).toHaveLength(1);
    expect(storedStyles()[0]).not.toBe(first);
    expect(boldRules()).toHaveLength(2);
    expect(storedStyles()[0].textContent).not.toContain(bold);
    expect(load).toHaveBeenCalledWith('normal 700 16px "Poppins"', "Label");
  });
});
