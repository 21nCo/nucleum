import { describe, expect, it } from "vitest";
import { resolveLivePreviewUrl, resolveUrlData } from "@nucleum/features/memory/node/url.utils";

describe("resolveUrlData", () => {
  it.each([
    ["a site's own host", "https://memotron.io/notes/1"],
    ["a subdomain of a listed host", "https://app.memotron.io/notes/1"],
    ["a pattern entry", "https://embed.figma.com/file/abc"],
    ["a bare host, as the web clipper passes it", "www.youtube.com"]
  ])("matches %s", (_case, url) => {
    expect(resolveUrlData(url)).toBeDefined();
  });

  it.each([
    ["a javascript: link that ends with a listed host", "javascript:alert(1)//x.memotron.io"],
    ["a data: link", "data:text/html,<p>x</p>//x.memotron.io"],
    ["a look-alike host", "https://evilmemotron.io/"],
    ["a listed host inside another host", "https://memotron.io.evil.com/"],
    ["a listed host given as the user name", "https://memotron.io@evil.com/"],
    ["user info in front of a pattern entry", "https://github.com@evil.com/x"],
    ["a pattern host followed by another domain", "https://github.com.evil.com/"],
    ["an encoded pattern host followed by another domain", "https://%67ithub.com.evil.com/"],
    ["plain text", "not a link"]
  ])("does not match %s", (_case, url) => {
    expect(resolveUrlData(url)).toBeUndefined();
  });

  it("offers a live preview only for allowlisted http and https links", () => {
    expect(resolveUrlData("https://embed.figma.com/file/abc")?.isIframeable).toBe(true);
    expect(resolveUrlData("javascript:alert(1)//embed.figma.com/file/abc")).toBeUndefined();
  });
});

describe("resolveLivePreviewUrl", () => {
  const appOrigin = "https://app.nucleum.test";

  it.each([
    ["a listed pattern", "https://embed.figma.com/file/abc"],
    ["a listed host", "https://memotron.io/notes/1"],
    ["a subdomain of a listed host", "https://app.memotron.io/notes/1"]
  ])("previews %s", (_case, url) => {
    expect(resolveLivePreviewUrl(url, appOrigin)).toBe(url);
  });

  it("loads the checked link, not the saved text around it", () => {
    const saved = `${String.fromCharCode(0xa0)}https://embed.figma.com/file/abc `;
    expect(resolveLivePreviewUrl(saved, appOrigin)).toBe(
      "https://embed.figma.com/file/abc"
    );
  });

  it.each([
    ["a link on the app's own origin", "https://embed.figma.com/file/abc", "https://embed.figma.com"],
    ["a bare host", "memotron.io", appOrigin],
    ["a javascript: link", "javascript:alert(1)//embed.figma.com/file/abc", appOrigin],
    ["a look-alike host", "https://evilfigma.com/file/abc", appOrigin],
    ["a listed host inside another host", "https://memotron.io.evil.com/", appOrigin],
    ["user info in front of a listed host", "https://memotron.io@evil.com/", appOrigin],
    ["an unlisted host", "https://example.com/", appOrigin]
  ])("does not preview %s", (_case, url, origin) => {
    expect(resolveLivePreviewUrl(url, origin)).toBeUndefined();
  });
});
