import { describe, it, expect } from "vitest";
import {
  isValidUrl,
  isUrlMatchPattern,
  resolveHostname
} from "@21n/shared-utils/url.utils";

describe("isValidUrl", () => {
  it("should return true for valid URLs", () => {
    const validUrls = [
      "https://example.com",
      "https://sub.domain.com/path?query=1",
      "http://192.168.1.1",
      "https://docs.google.com/document/d/1IA9Z5rcIm_KRxvh_L42d2NDdYRHZ72MfszhyJrsmf5A/edit?tab=t.0#heading=h.vo0i6g1qeifg"
    ];

    validUrls.forEach((url) => {
      expect(isValidUrl(url)).toBe(true);
    });
  });

  it("should return false for invalid URLs", () => {
    const invalidUrls = [
      "not-a-url",
      "http://",
      "https://",
      "",
      "ftp://invalid",
      "http://invalid.",
      undefined,
      null
    ];

    invalidUrls.forEach((url) => {
      expect(isValidUrl(url)).toBe(false);
    });
  });
});

describe("isUrlMatchPattern", () => {
  it("accepts http, https, and protocol-relative links", () => {
    expect(isUrlMatchPattern("https://example.com/path")).toBe(true);
    expect(isUrlMatchPattern("example.com/path")).toBe(true);
    expect(isUrlMatchPattern("//example.com/path")).toBe(true);
  });

  it("rejects unsupported schemes and whitespace", () => {
    expect(isUrlMatchPattern("javascript:alert(1)")).toBe(false);
    expect(isUrlMatchPattern("vbscript:alert(1)")).toBe(false);
    expect(isUrlMatchPattern("example .com")).toBe(false);
  });
});

describe("resolveHostname", () => {
  it("returns the host without a leading www.", () => {
    expect(resolveHostname("https://www.example.org/a?b=1")).toBe("example.org");
    expect(resolveHostname("https://gist.github.com/x")).toBe("gist.github.com");
  });

  it("returns undefined for a missing or unparseable link", () => {
    expect(resolveHostname(undefined)).toBeUndefined();
    expect(resolveHostname("")).toBeUndefined();
    expect(resolveHostname("not a url")).toBeUndefined();
  });
});
