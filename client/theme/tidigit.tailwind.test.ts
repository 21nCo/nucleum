import themer from "tailwindcss-themer";
import { describe, expect, it } from "vitest";

import colorSchemes from "@21n/theme/colorschemes.json";
import {
  FRAME_PALETTE_TOKENS,
  deriveFramePalette,
  resolveDarkFrameSource,
  splitFramePalette,
  toRgbTriplet
} from "@21n/theme/frame-palette.js";
import tailwindConfig from "@21n/theme/tidigit.tailwind.js";

type Rules = Record<string, Record<string, string>>;
type ThemePlugin = {
  config?: { theme?: { extend?: { colors?: Record<string, unknown> } } };
};

/** Runs Tailwind plugins and merges the base styles they add, by selector. */
function collectBaseStyles(plugins: readonly unknown[]): Rules {
  const rules: Rules = {};
  const api = {
    addBase(added: Rules) {
      for (const [selector, declarations] of Object.entries(added)) {
        rules[selector] = { ...rules[selector], ...declarations };
      }
    },
    addVariant() {},
    e: (name: string) => name
  };
  for (const plugin of plugins) {
    const run = (
      typeof plugin === "function"
        ? plugin
        : (plugin as { handler: unknown }).handler
    ) as (pluginApi: typeof api) => void;
    run(api);
  }
  return rules;
}

function pickFrameVariables(declarations: Record<string, string> = {}) {
  return Object.fromEntries(
    FRAME_PALETTE_TOKENS.map((token) => `--colors-${token}`)
      .filter((name) => name in declarations)
      .map((name) => [name, declarations[name]])
  );
}

/** The variables the themer's public plugin writes for a set of colours. */
function themerVariables(colors: Record<string, string>) {
  const themed = collectBaseStyles([
    themer({ themes: [{ name: "sample", extend: { colors } }] })
  ]);
  return themed[".sample"];
}

const rules = collectBaseStyles(tailwindConfig.plugins);

const framePalettes = colorSchemes.flatMap((scheme) => {
  const darkSource = resolveDarkFrameSource(scheme, colorSchemes);
  if (scheme.hasFramePalette) {
    const { framePalette } = splitFramePalette(scheme.colors);
    return [{ selector: scheme.tailwindSelector, framePalette }];
  }
  if (!darkSource) return [];
  const framePalette = deriveFramePalette(scheme.colors, darkSource.colors);
  return [{ selector: scheme.tailwindSelector, framePalette }];
});

describe("Tailwind frame palette variables", () => {
  it.each([".cs_graphite_light", ".cs_graphite_dark"])(
    "%s emits all 33 as comma-separated RGB triplets",
    (selector) => {
      const values = Object.values(pickFrameVariables(rules[selector]));
      expect(values).toHaveLength(33);
      for (const value of values) {
        expect(value).toMatch(/^\d+(\.\d+)?, \d+(\.\d+)?, \d+(\.\d+)?$/);
      }
    }
  );

  it("reach only schemes with an authored or dark-sibling frame", () => {
    const emitting = Object.keys(rules).filter(
      (selector) => Object.keys(pickFrameVariables(rules[selector])).length > 0
    );
    expect(rules).toHaveProperty(":root");
    expect(emitting.sort()).toEqual(
      framePalettes.map(({ selector }) => `.${selector}`).sort()
    );
  });

  it.each(framePalettes)(
    "$selector gets the values the themer writes for the same colours",
    ({ selector, framePalette }) => {
      expect(pickFrameVariables(rules[`.${selector}`])).toEqual(
        themerVariables(framePalette)
      );
    }
  );

  it("stay out of the Tailwind colours", () => {
    const colors = Object.assign(
      {},
      ...(tailwindConfig.plugins as ThemePlugin[]).map(
        (plugin) => plugin.config?.theme?.extend?.colors
      )
    );
    expect(colors).toHaveProperty("bgs1");
    expect(FRAME_PALETTE_TOKENS.filter((token) => token in colors)).toEqual([]);
  });
});

describe("toRgbTriplet", () => {
  it.each([
    ["hsl(0 0% 100%)", "255, 255, 255"],
    ["hsl(0 100% 50%)", "255, 0, 0"],
    ["hsl(360 100% 50%)", "255, 0, 0"],
    ["hsl(120 100% 50%)", "0, 255, 0"],
    ["hsl(240 100% 50%)", "0, 0, 255"]
  ])("converts %s", (value, triplet) => {
    expect(toRgbTriplet(value)).toBe(triplet);
  });

  it.each([
    "hsl(0.1 100% 50%)",
    "hsl(210.3 50% 40%)",
    "hsl(400.7 60.5% 20.25%)"
  ])("matches the themer's digits for %s", (value) => {
    expect(themerVariables({ sample: value })).toEqual({
      "--colors-sample": toRgbTriplet(value)
    });
  });

  it.each([
    "#ffffff",
    "hsl(0 50% 50%",
    "hsl(1.2.3 50% 50%)",
    "hsl(0, 50%, 50%)",
    "hsl(0 50% 50% / 0.5)",
    "hsl(-0.3 50% 40%)",
    "hsl(0 120% 50%)",
    "hsl(0 50% 120%)"
  ])("rejects %s", (value) => {
    expect(() => toRgbTriplet(value)).toThrow(`found "${value}"`);
  });
});
