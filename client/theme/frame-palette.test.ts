import { describe, expect, it } from "vitest";

import colorSchemes from "@21n/theme/colorschemes.json";
import {
  FRAME_PALETTE_TOKENS,
  contrastRatio,
  deriveFramePalette,
  resolveDarkFrameSource,
  resolveFramePaletteAttribute,
  splitFramePalette
} from "@21n/theme/frame-palette.js";
import { FrameTone, resolveFrameTone } from "@21n/theme/frame-tone";
import { colorSchemeFamilies } from "@21n/theme/colorscheme-catalog";

import themeLayerSource from "../shell/layers/themeLayer/ThemeLayer.svelte?raw";

const framedSchemes = colorSchemes.filter(
  (scheme) => (scheme as { hasFramePalette?: boolean }).hasFramePalette
);

function readRule(selector: string) {
  const start = themeLayerSource.indexOf(`:global(${selector})`);
  expect(start).toBeGreaterThan(-1);
  const open = themeLayerSource.indexOf("{", start);
  return themeLayerSource.slice(open + 1, themeLayerSource.indexOf("}", open));
}

describe("frame palette", () => {
  it("is used by the Graphite and Studio schemes", () => {
    expect(framedSchemes.map((scheme) => scheme.tailwindSelector)).toEqual([
      "cs_graphite_light",
      "cs_graphite_dark",
      "cs_ember_light",
      "cs_ember_dark",
      "cs_glacier_light",
      "cs_glacier_dark",
      "cs_lilac_light",
      "cs_lilac_dark",
      "cs_moss_light",
      "cs_moss_dark"
    ]);
  });

  it("lists every frame and content token the ThemeLayer remap reads", () => {
    const read = new Set(
      [
        ...themeLayerSource.matchAll(/--colors-\w+:\s*var\(--colors-(\w+)\)/g)
      ].map((match) => match[1])
    );
    expect([...read].sort()).toEqual([...FRAME_PALETTE_TOKENS].sort());
  });

  it.each(framedSchemes.map((scheme) => [scheme.tailwindSelector, scheme]))(
    "%s defines every frame palette token",
    (_, scheme) => {
      const colors: Record<string, string | undefined> = scheme.colors;
      const missing = FRAME_PALETTE_TOKENS.filter((token) => !colors[token]);
      expect(missing).toEqual([]);
    }
  );

  it("is not defined by schemes without the flag", () => {
    const leaking = colorSchemes
      .filter((scheme) => !framedSchemes.includes(scheme))
      .flatMap((scheme) =>
        FRAME_PALETTE_TOKENS.filter((token) => token in scheme.colors).map(
          (token) => `${scheme.tailwindSelector}:${token}`
        )
      );
    expect(leaking).toEqual([]);
  });
});

describe("frame palette remap", () => {
  it("draws on the frame accent with fonaps3 inside the chrome", () => {
    expect(readRule("[data-frame-palette] .app-chrome")).toMatch(
      /--colors-onaps3:\s*var\(--colors-fonaps3\);/
    );
  });

  it("paints the framed ground in the frame's tone only while a frame palette is on", () => {
    expect(readRule("[data-frame-palette]")).toMatch(
      /--colors-frame-ground:\s*var\(--colors-fbgs2\);/
    );
  });

  it("draws lines around chrome cells in the frame's border, content's inside content", () => {
    expect(readRule("[data-frame-palette] .app-chrome")).toMatch(
      /--colors-chrome-cell-line:\s*var\(--colors-fbrs3\);/
    );
    expect(readRule("[data-frame-palette] .app-chrome .app-content")).toMatch(
      /--colors-chrome-cell-line:\s*var\(--colors-cbrs3\);/
    );
  });

  it("unsets onaps3 inside content so it falls back to the content accent", () => {
    expect(readRule("[data-frame-palette] .app-chrome .app-content")).toMatch(
      /--colors-onaps3:\s*initial;/
    );
  });
});

describe("resolveFramePaletteAttribute", () => {
  it("sets data-frame-palette only for a scheme with a frame palette", () => {
    const attributes = colorSchemes.map((scheme) => [
      scheme.tailwindSelector,
      resolveFramePaletteAttribute(scheme)
    ]);
    expect(
      attributes
        .filter(([, value]) => value !== undefined)
        .map(([selector]) => selector)
    ).toEqual(framedSchemes.map((scheme) => scheme.tailwindSelector));
  });

  it("adds light schemes with a dark sibling when the frame tone is dark", () => {
    const withDarkFrame = colorSchemes
      .filter(
        (scheme) =>
          resolveFramePaletteAttribute(scheme, {
            frameTone: FrameTone.Dark,
            schemes: colorSchemes
          }) !== undefined
      )
      .map((scheme) => scheme.tailwindSelector);
    expect(withDarkFrame).toEqual(
      expect.arrayContaining([
        ...framedSchemes.map((scheme) => scheme.tailwindSelector),
        "cs_tidigit_light_blue",
        "cs_tidigit_light",
        "cs_solarized_light"
      ])
    );
    const darkSchemes = colorSchemes.filter(
      (scheme) => scheme.isDark && !framedSchemes.includes(scheme)
    );
    expect(
      darkSchemes.filter((scheme) => withDarkFrame.includes(scheme.tailwindSelector))
    ).toEqual([]);
  });

  it("is absent without a colour scheme", () => {
    expect(resolveFramePaletteAttribute(undefined)).toBeUndefined();
    expect(resolveFramePaletteAttribute(null)).toBeUndefined();
  });
});

describe("resolveDarkFrameSource", () => {
  const find = (id: string) => colorSchemes.find((scheme) => scheme.id === id);

  it("pairs a light scheme with its family's dark scheme", () => {
    for (const family of colorSchemeFamilies) {
      const light = family.lightId && find(family.lightId);
      if (!light || light.hasFramePalette || family.id === "default") continue;
      expect([light.id, resolveDarkFrameSource(light, colorSchemes)?.id]).toEqual(
        [light.id, family.darkId]
      );
    }
  });

  it("has no source for dark schemes or schemes with their own frame", () => {
    for (const scheme of colorSchemes) {
      if (scheme.isDark || scheme.hasFramePalette) {
        expect(resolveDarkFrameSource(scheme, colorSchemes)).toBeUndefined();
      }
    }
  });
});

describe("deriveFramePalette", () => {
  it("takes the frame from the dark scheme and the content from the light one", () => {
    const light = find("colorscheme:clean_tokyonight_light")!;
    const dark = find("colorscheme:clean_tokyonight_dark")!;
    const tokens = deriveFramePalette(light.colors, dark.colors);
    expect(Object.keys(tokens).sort()).toEqual([...FRAME_PALETTE_TOKENS].sort());
    expect(tokens.fbgs1).toBe(dark.colors.bgs1);
    expect(tokens.cbgs1).toBe(light.colors.bgs1);
    expect(tokens.faps3).toBe(dark.colors.aps1);
  });

  it("fills the frame accent and keeps text on it readable", () => {
    for (const light of colorSchemes) {
      const dark = resolveDarkFrameSource(light, colorSchemes);
      if (!dark) continue;
      const tokens = deriveFramePalette(light.colors, dark.colors);
      expect([light.id, contrastRatio(tokens.faps3, tokens.fonaps3)]).toEqual([
        light.id,
        expect.any(Number)
      ]);
      expect(contrastRatio(tokens.faps3, tokens.fonaps3)).toBeGreaterThan(4);
    }
  });

  function find(id: string) {
    return colorSchemes.find((scheme) => scheme.id === id);
  }
});

describe("resolveFrameTone", () => {
  it("falls back to match for unknown values", () => {
    expect(resolveFrameTone("dark")).toBe(FrameTone.Dark);
    expect(resolveFrameTone(undefined)).toBe(FrameTone.Match);
    expect(resolveFrameTone("bright")).toBe(FrameTone.Match);
  });
});

describe("splitFramePalette", () => {
  it("keeps frame palette tokens out of the Tailwind colours", () => {
    const [graphite] = framedSchemes;
    const { colors, framePalette } = splitFramePalette(graphite.colors);
    expect(Object.keys(framePalette).sort()).toEqual(
      [...FRAME_PALETTE_TOKENS].sort()
    );
    expect(FRAME_PALETTE_TOKENS.filter((token) => token in colors)).toEqual([]);
    expect(colors.bgs2).toBe(graphite.colors.bgs2);
    expect(colors.fgs1).toBe(graphite.colors.fgs1);
    expect(colors.aps1).toBe(graphite.colors.aps1);
  });

  it("leaves schemes without a frame palette unchanged", () => {
    const plain = colorSchemes.find(
      (scheme) => scheme.tailwindSelector === "cs_tidigit_light"
    )!;
    const { colors, framePalette } = splitFramePalette(plain.colors);
    expect(colors).toEqual(plain.colors);
    expect(framePalette).toEqual({});
  });
});
