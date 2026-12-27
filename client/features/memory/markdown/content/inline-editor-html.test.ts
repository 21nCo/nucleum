import { render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";

import { extractInlineMarkdownFromHtml } from "@21n/ui/elements/markdown/markdown.utils";
import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";
import { escapeStoredTags, replaceFirstInText, replaceInText, sanitizeInlineEditorHtml } from "@nucleum/features/memory/markdown/content/inline-editor-html";
import { headingTextFromHtml, textToMdBlocks } from "@nucleum/features/memory/markdown/markdown.utils";

async function renderEditor(content: string, isReadOnly = false) {
  const view = render(InlineMarkdownTextInput, {
    props: { id: "editor-under-test", content, isReadOnly, isMarkdown: true }
  });
  await tick();
  return view.container;
}

/** Expects only the elements and attributes the editor itself writes. */
function expectEditorMarkup(container: Element) {
  expect(container.querySelectorAll("img, script")).toHaveLength(0);
  for (const element of container.querySelectorAll("*")) {
    for (const { name, value } of element.attributes) {
      expect(name).not.toMatch(/^on|^data-flag$/);
      if (name === "href" || name === "data-href") expect(value).not.toMatch(/^javascript:/);
    }
  }
}

const markupCases = [
  "<img>",
  "<script></script>",
  '<a href="javascript:void(0)">a</a>',
  '<b onclick="void 0">a</b>',
  '<placeholder class="inline-link" data-href="javascript:void(0)" data-label="a">a</placeholder>',
  '[a" data-flag="1](https://example.com)',
  '[a](resource=node:1"><img>)'
];

describe("inline editor markup", () => {
  for (const [index, content] of markupCases.entries()) {
    for (const isReadOnly of [false, true]) {
      it(`renders case ${index} (read only: ${isReadOnly})`, async () => {
        expectEditorMarkup(await renderEditor(content, isReadOnly));
      });
    }
  }

  it("keeps the formatting and links the editor emits", async () => {
    const container = await renderEditor(
      "**bold** *italic* __under__ `code` [site](https://example.com/a?b=1)<br>end"
    );
    expect(container.querySelector("b")?.textContent).toBe("bold");
    expect(container.querySelector("i")?.textContent).toBe("italic");
    expect(container.querySelector("u")?.textContent).toBe("under");
    expect(container.querySelector("span.font-mono")?.textContent).toBe("code");
    expect(container.querySelector("br")).not.toBeNull();
    const link = container.querySelector("placeholder.inline-link");
    expect(link?.getAttribute("data-href")).toBe("https://example.com/a?b=1");
  });

  it("leaves emitted markup and surrounding spaces as written", () => {
    for (const html of [
      "  indented <b>bold</b> ",
      '<i>a</i><br><div>b</div><s>c</s><span id="x1" class="font-mono">d</span>',
      "plain -&gt; text &amp; more"
    ]) {
      expect(sanitizeInlineEditorHtml(html)).toBe(html);
    }
  });

  it("leaves copied block text and code unchanged when pasted", () => {
    const copied = "R&amp;D a < b &lt;i> [x](https://example.com/?a=1&amp;b=2)";
    expect(textToMdBlocks(copied)[0]?.body).toBe(copied);
    const [code] = textToMdBlocks("```<b> && c");
    expect((code?.body as { text: string }).text).toBe("<b> && c");
  });

  it("keeps soft line breaks and reads heading text back as plain text", () => {
    expect(textToMdBlocks("- one<br>two")[0]?.body).toMatchObject({ text: "one<br>two" });
    const [heading] = textToMdBlocks("# List<T> &amp; more");
    expect(headingTextFromHtml(String(heading?.label))).toBe("List<T> & more");
  });

  it("keeps the record id of a mention", () => {
    for (const id of ["node:abc123", "collection:abc", "goal:abc", "task:abc"]) {
      const html = `<placeholder class="inline-mention" data-record-id="${id}" data-label="Plan">Plan</placeholder>`;
      expect(sanitizeInlineEditorHtml(html)).toBe(html);
    }
  });

  it("mounts a stored mention with its record id", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }));
    const container = await renderEditor("See [Plan](resource=node:abc123)");
    await waitFor(() =>
      expect(container.querySelector("a.inline-mention")?.getAttribute("data-record-id")).toBe(
        "node:abc123"
      )
    );
  });

  it("keeps link and mention labels exactly as written", () => {
    for (const label of ["Run ", "a --> b", "Array<T[]>", "</style>"]) {
      const holder = document.createElement("div");
      const placeholder = document.createElement("placeholder");
      placeholder.setAttribute("data-label", label);
      holder.innerHTML = sanitizeInlineEditorHtml(placeholder.outerHTML);
      expect(holder.querySelector("placeholder")?.getAttribute("data-label")).toBe(label);
    }
  });

  it("replaces text only and uses the replacement as written", () => {
    const html = 'a **b** <span data-label="**c** :q">:q</span>';
    expect(replaceInText(html, /\*\*([^*]+?)\*\*/g, (_match, text) => `<b>${text}</b>`)).toBe(
      'a <b>b</b> <span data-label="**c** :q">:q</span>'
    );
    expect(replaceFirstInText(html, ":q", "$` $& $'")).toBe(
      'a **b** <span data-label="**c** :q">$` $& $\'</span>'
    );
  });

  it("shows other link destinations as their label", async () => {
    const container = await renderEditor(
      '<placeholder class="inline-link" data-href="mailto:a@example.com" data-label="Team">Team</placeholder> [site](https://example.com)'
    );
    await waitFor(() => expect(container.querySelectorAll("a.inline-link")).toHaveLength(1));
    expect(container.textContent).toContain("Team");
  });

  it("stores pasted lines as text", async () => {
    const blocks = textToMdBlocks("<img>\n# <script></script>\n- a & <b>b</b>\n> quoted");
    const bodies = blocks.map((block) =>
      typeof block.body === "string" ? block.body : ((block.body as { text?: string }).text ?? "")
    );
    expect(bodies).toEqual(["&lt;img>", "&lt;script>&lt;/script>", "a & &lt;b>b&lt;/b>", "quoted"]);
    for (const [index, body] of bodies.entries()) {
      const container = await renderEditor(body, true);
      expectEditorMarkup(container);
      expect(container.querySelector("b")).toBeNull();
      expect(container.textContent, `line ${index}`).not.toBe("");
      document.body.innerHTML = "";
    }
  });

  it("shows stored tags it does not format as written and keeps them on save", async () => {
    const container = await renderEditor(
      "H<sub>2</sub>O Map<String, User> <!-- note --> a<br><div>b</div> [d](https://example.com)"
    );
    const editor = container.querySelector("#editor-under-test")!;
    await waitFor(() => expect(container.querySelector("a.inline-link")).not.toBeNull());
    for (const text of ["H<sub>2</sub>O", "Map<String, User>", "<!-- note -->"]) {
      expect(editor.textContent).toContain(text);
    }
    expect(editor.querySelector("br")).not.toBeNull();
    const saved = extractInlineMarkdownFromHtml(editor.innerHTML);
    expect(saved).toContain("H&lt;sub&gt;2&lt;/sub&gt;O");
    expect(saved).toContain("Map&lt;String, User&gt;");
    expect(saved).toContain("<div>b</div>");
  });

  it("keeps a link destination with punctuation", () => {
    const holder = document.createElement("div");
    const placeholder = document.createElement("placeholder");
    placeholder.setAttribute("data-href", "https://example.com/?q=a-->b");
    holder.innerHTML = sanitizeInlineEditorHtml(placeholder.outerHTML);
    expect(holder.querySelector("placeholder")?.getAttribute("data-href")).toBe(
      "https://example.com/?q=a-->b"
    );
  });

  it("keeps the editor's line breaks when copied block text is pasted", () => {
    const copied = "First<div>Second</div><div><br></div>";
    expect(textToMdBlocks(copied)[0]?.body).toBe(copied);
  });

  it("renders stored link and mention markup and ordinary links", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }));
    const container = await renderEditor(
      'See <placeholder class="inline-mention" data-record-id="node:abc123" data-label="Plan" > Plan </placeholder> <placeholder class="inline-link" data-href="https://example.com/a" data-label="A" >A</placeholder> <a href="https://example.com/guide">Guide</a> <a class="inline-link underline" data-label="a > b" href="https://example.com/b">a > b</a> [c](https://example.com/c)'
    );
    const editor = container.querySelector("#editor-under-test")!;
    await waitFor(() => {
      expect(editor.querySelector("a.inline-mention")?.getAttribute("data-record-id")).toBe(
        "node:abc123"
      );
      expect(editor.querySelectorAll("placeholder")).toHaveLength(0);
    });
    expect(editor.querySelector('a[href="https://example.com/guide"]')?.textContent).toBe("Guide");
    expect(editor.querySelector('a[href="https://example.com/b"]')).not.toBeNull();
    expect(editor.textContent).not.toContain("<");
  });

  it("shows a link it does not render together with its closing tag", async () => {
    const container = await renderEditor('<a href="ftp://example.com">files</a> <b>bold</b>');
    const editor = container.querySelector("#editor-under-test")!;
    expect(editor.textContent).toContain('<a href="ftp://example.com">files</a>');
    expect(editor.querySelector("b")?.textContent).toBe("bold");
  });

  it.each([
    { href: "https://example.com/a", title: "Setup: guide" },
    { href: "https://example.com/?q=a-->b", title: "a --> b" },
    { href: "/guide", title: "Guide" },
    { href: "guide/start?step=1", title: "Guide" }
  ])("keeps a stored link as written: $href", ({ href, title }) => {
    const stored = document.createElement("div");
    stored.innerHTML = "<a>Guide</a>";
    stored.querySelector("a")?.setAttribute("href", href);
    stored.querySelector("a")?.setAttribute("title", title);
    const shown = document.createElement("div");
    shown.innerHTML = sanitizeInlineEditorHtml(escapeStoredTags(stored.innerHTML));
    expect(shown.querySelector("a")?.getAttribute("href")).toBe(href);
    expect(shown.querySelector("a")?.getAttribute("title")).toBe(title);
  });

  it("shows a link with other attributes as written", () => {
    const stored = '<a href="https://example.com" download="a">Guide</a>';
    const shown = document.createElement("div");
    shown.innerHTML = sanitizeInlineEditorHtml(escapeStoredTags(stored));
    expect(shown.textContent).toBe(stored);
  });

  it("reads a long unfinished tag without stalling", () => {
    const stored = `<answers${" --prefix=/usr/local/share/app".repeat(40)}`;
    const started = performance.now();
    expect(escapeStoredTags(stored)).toBe(`&lt;${stored.slice(1)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
