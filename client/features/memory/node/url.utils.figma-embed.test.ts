import { describe, expect, it } from "vitest";
import { resolveUrlData } from "@nucleum/features/memory/node/url.utils";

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
