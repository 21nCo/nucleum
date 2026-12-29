import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

import colorSchemesBranding from "@21n/theme/colorschemes-branding.json";
import colorSchemes from "@21n/theme/colorschemes.json";
import {
  renderSchemesCss,
  schemeTailwindColors
} from "@21n/theme/scheme-variables.js";

const themeDirectory = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(themeDirectory, "generated/schemes.css"), "utf8");

const variables = new Map<string, Record<string, string>>();
postcss.parse(css).walkRules((rule) => {
  const declarations: Record<string, string> = {};
  rule.walkDecls(({ prop, value }) => {
    declarations[prop] = value;
  });
  for (const selector of rule.selectors) variables.set(selector, declarations);
});

describe("Generated colour scheme stylesheet", () => {
  it("is up to date with the colour scheme files", () => {
    expect(css).toBe(renderSchemesCss());
  });

  it("gives every scheme a data-theme block shared with its class", () => {
    const schemes = [
      ...colorSchemes.map(({ id, tailwindSelector }) => [id, tailwindSelector]),
      ...colorSchemesBranding.map(({ name }) => [name, name])
    ];
    for (const [id, className] of schemes) {
      expect(variables.get(`[data-theme="${id}"]`), id).toBeDefined();
      expect(variables.get(`[data-theme="${id}"]`), id).toBe(
        variables.get(`.${className}`)
      );
    }
  });

  it.each([
    [
      "colorscheme:clean_tidyblue_light",
      "--colors-aps1",
      "44.47200000000003 112.03680000000001 220.72799999999998"
    ],
    [
      "colorscheme:clean_tidyblue_light",
      "--colors-ass2",
      "240.72000000000003 212.568 167.28"
    ],
    [
      "colorscheme:clean_tidymono_light",
      "--colors-bgg1",
      "96.89999999999998 255 112.70999999999998"
    ],
    ["cs_blank", "--colors-accent2", "101 102 241"]
  ])("writes %s %s as RGB channels", (id, name, channels) => {
    expect(variables.get(`[data-theme="${id}"]`)?.[name]).toBe(channels);
  });

  it("defines every Tailwind colour and reads it with an alpha slot", () => {
    const defined = new Set(
      [...variables.values()].flatMap((declarations) =>
        Object.keys(declarations)
      )
    );
    for (const [name, value] of Object.entries(schemeTailwindColors)) {
      expect(value).toBe(`rgb(var(--colors-${name}) / <alpha-value>)`);
      expect(defined).toContain(`--colors-${name}`);
    }
  });

  it("separates the channels of every colour with spaces", () => {
    for (const [selector, declarations] of variables) {
      for (const [name, value] of Object.entries(declarations)) {
        if (!name.startsWith("--colors-")) continue;
        expect(value, `${selector} ${name}`).toMatch(
          /^\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)?$/
        );
      }
    }
  });

  it("is never read with a comma before the alpha", () => {
    const client = join(themeDirectory, "..");
    const commaAlpha = /rgba?\(\s*var\(\s*--colors-[^()]*\)\s*,/g;
    const readers = readdirSync(client, { recursive: true, encoding: "utf8" })
      .filter(
        (file) =>
          /\.(svelte|css|ts|js|html)$/.test(file) &&
          !/\.test\.|node_modules/.test(file)
      )
      .flatMap((file) =>
        (readFileSync(join(client, file), "utf8").match(commaAlpha) ?? []).map(
          (reader) => `${file}: ${reader}`
        )
      );
    expect(readers).toEqual([]);
  });
});
