import { readFileSync } from "node:fs";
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

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "generated/schemes.css"),
  "utf8"
);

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
      "44.47200000000003, 112.03680000000001, 220.72799999999998"
    ],
    [
      "colorscheme:clean_tidyblue_light",
      "--colors-ass2",
      "240.72000000000003, 212.568, 167.28"
    ],
    [
      "colorscheme:clean_tidymono_light",
      "--colors-bgg1",
      "96.89999999999998, 255, 112.70999999999998"
    ],
    ["cs_blank", "--colors-accent2", "101, 102, 241"]
  ])("writes %s %s as an RGB triplet", (id, name, triplet) => {
    expect(variables.get(`[data-theme="${id}"]`)?.[name]).toBe(triplet);
  });

  it("defines every Tailwind colour and reads it with an alpha slot", () => {
    const defined = new Set(
      [...variables.values()].flatMap((declarations) =>
        Object.keys(declarations)
      )
    );
    for (const [name, value] of Object.entries(schemeTailwindColors)) {
      expect(value).toBe(`rgba(var(--colors-${name}), <alpha-value>)`);
      expect(defined).toContain(`--colors-${name}`);
    }
  });
});
