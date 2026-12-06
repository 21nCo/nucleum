import { describe, expect, it } from "vitest";
import {
  canonicalLanguage,
  getReadyHighlighter,
  loadHighlighter
} from "./code-block-highlighter";

describe("code block highlighting", () => {
  it.each([
    [" JS ", "javascript"],
    ["ml", "sml"],
    ["ls", "livescript"],
    [42, "plaintext"]
  ])("resolves %s to %s", (label, grammar) => {
    expect(canonicalLanguage(label)).toBe(grammar);
  });

  it("loads embedded grammars when the selected language needs them", async () => {
    expect(getReadyHighlighter("perl")).toBeUndefined();

    const highlighter = await loadHighlighter("perl", "");

    expect(highlighter?.getLanguage("perl")).toBeDefined();
    expect(highlighter?.getLanguage("mojolicious")).toBeDefined();
    expect(highlighter?.getLanguage("haskell")).toBeUndefined();
    expect(await loadHighlighter("typescriptreact", "")).toBeUndefined();
  });

  it("keeps isolated header lines on the eager registry", async () => {
    const headers = "Content-Type: text/plain\n\nUser-Agent: curl";

    const ready = getReadyHighlighter("http");
    expect(await loadHighlighter("http", headers)).toBe(ready);
  });

  it("keeps a bodyless response on the eager registry", async () => {
    const response = "HTTP/1.1 204 No Content\nContent-Length: 0\n\n\n";
    const ready = getReadyHighlighter("http");

    expect(await loadHighlighter("http", response)).toBe(ready);
  });

  it("keeps HTTP headers available before loading body detection", async () => {
    const headers = "HTTP/1.1 200 OK\nContent-Type: text/plain";
    const ready = getReadyHighlighter("http");

    expect(ready?.highlight(headers, { language: "http" }).value).toContain(
      "hljs-attribute"
    );
    expect(await loadHighlighter("http", headers)).toBe(ready);

    const full = await loadHighlighter("http", headers + "\n\nmy $name = 42;");

    expect(full).not.toBe(ready);
    expect(full?.getLanguage("haskell")).toBeDefined();
  });
});
