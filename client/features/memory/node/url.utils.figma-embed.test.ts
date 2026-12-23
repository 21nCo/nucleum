import { describe, expect, it } from "vitest";
import {
  resolveFigmaEmbedUrl,
  resolveUrlData,
  sanitizeAndResolve
} from "@nucleum/features/memory/node/url.utils";

describe("Figma embed links", () => {
  it.each([
    [
      "capital letters in the scheme and host",
      "HTTPS://FIGMA.com/design/abc",
      "https://embed.figma.com/design/abc?embed-host=21n"
    ],
    [
      "capital letters in the host and the path",
      "https://WWW.Figma.Com/board/AbC/Name",
      "https://embed.figma.com/board/AbC/Name?embed-host=21n"
    ],
    [
      "spaces around the link",
      " https://figma.com/design/abc ",
      "https://embed.figma.com/design/abc?embed-host=21n"
    ],
    [
      "a non-breaking space before and after it",
      "\u00a0https://figma.com/design/abc\u00a0",
      "https://embed.figma.com/design/abc?embed-host=21n"
    ],
    [
      "a default port",
      "http://figma.com:80/design/abc",
      "https://embed.figma.com/design/abc?embed-host=21n"
    ],
    [
      "a query",
      "https://www.figma.com/design/abc/Name?node-id=1-2&t=x",
      "https://embed.figma.com/design/abc/Name?node-id=1-2&t=x&embed-host=21n"
    ],
    [
      "no query",
      "https://figma.com/slides/abc",
      "https://embed.figma.com/slides/abc?embed-host=21n"
    ]
  ])("converts a link with %s", (_case, url, embedUrl) => {
    expect(resolveUrlData(url)?.convertToEmbedUrl?.(url)).toBe(embedUrl);
  });
});

describe("resolveFigmaEmbedUrl", () => {
  it.each([
    [
      "HTTPS://FIGMA.com/design/AbC?node-id=1-2",
      "https://embed.figma.com/design/AbC?node-id=1-2&embed-host=21n"
    ],
    [
      "https://www.figma.com/board/abc/Name",
      "https://embed.figma.com/board/abc/Name?embed-host=21n"
    ]
  ])("prepares %s from the embed field as an embed link", (input, embedUrl) => {
    const sanitized = sanitizeAndResolve(input);
    if (typeof sanitized === "string") throw new Error("Expected a link");
    expect(resolveFigmaEmbedUrl(sanitized.url)).toBe(embedUrl);
  });

  it.each([
    "https://embed.figma.com/design/abc?embed-host=21n",
    "https://www.figma.com/community",
    "https://notfigma.com/design/abc",
    "https://www.canva.com/design/abc/def/view",
    "https://replit.com/@example/demo",
    "https://www.youtube.com/watch?v=abc",
    "HTTPS://Example.com/Page",
    "not a link"
  ])("returns %s as it was passed", (url) => {
    expect(resolveFigmaEmbedUrl(url)).toBe(url);
  });
});
