import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

import { RIGHT_DRAWER_CLASSES } from "./right-drawer.js";
import {
  schemeTailwindColors,
  schemeTailwindFonts
} from "./scheme-variables.js";

/**
 * Reads the generated scheme stylesheet as Tailwind base styles, keyed by
 * selector.
 *
 * @returns {Record<string, Record<string, string>>}
 */
function readSchemeStyles() {
  const file = join(
    dirname(fileURLToPath(import.meta.url)),
    "generated/schemes.css"
  );
  /** @type {Record<string, Record<string, string>>} */
  const styles = {};
  postcss
    .parse(readFileSync(file, "utf8"), { from: file })
    .walkRules((rule) => {
      /** @type {Record<string, string>} */
      const declarations = {};
      rule.walkDecls(({ prop, value }) => {
        declarations[prop] = value;
      });
      styles[rule.selectors.join(", ")] = declarations;
    });
  return styles;
}

const schemePlugin = {
  /** @param {{ addBase: (styles: ReturnType<typeof readSchemeStyles>) => void }} api */
  handler({ addBase }) {
    addBase(readSchemeStyles());
  },
  config: {
    theme: {
      extend: {
        fontFamily: schemeTailwindFonts,
        colors: schemeTailwindColors,
        rotate: {
          270: "270deg"
        }
      }
    }
  }
};

export default {
  content: [
    "./src/**/*.{html,js,svelte,ts}",
    "./lib/**/*.{html,js,svelte,ts}",
    "../../client/**/*.{html,js,svelte,ts}"
  ],
  theme: {
    screens: {
      /**
       * @deprecated
       */
      xs: "480px",
      sm: "640px",
      md: "768px",
      lg: "1024px",
      xl: "1280px",

      portrait: { raw: "(orientation: portrait)" },
      landscape: { raw: "(orientation: landscape)" },
      /**
       * Mobile devices
       */
      mo: { raw: "(max-width: 600px) and (max-height: 1000px)" },
      /**
       * Non-touch devices (devices that can hover)
       */
      notouch: { raw: "(hover: hover) and (pointer: fine)" },
      /**
       * Touch devices
       */
      touch: { raw: "(hover: none) and (pointer: coarse)" },
      /**
       * Tablet in portrait, or vertical splits on laptop/desktop/tablet in landscape
       */
      tp: { raw: "(min-width: 600px) and (min-height: 500px)" },
      /**
       * Bigger tablets in landscape, entry laptops
       */
      lp: { raw: "(min-width: 1024px) and (min-height: 700px)" },
      /**
       * Desktop and bigger laptops
       */
      dp: { raw: "(min-width: 1500px) and (min-height: 700px)" },
      /**
       * 2k : 2K monitors and above, TVs etc
       */
      "2k": { raw: "(min-width: 2000px) and (min-height: 1000px)" },
      /**
       * Constrained width: handheld devices like phones, vertical narrow splits on desktop/laptop/tablet
       */
      cw: { raw: "(max-width: 600px)" },
      /**
       * Ultra wide
       */
      uw: "4000px",
      /**
       * Constrained height: Horizontal splits on desktop/laptop/tablet or when opened from laptop browser with too many toolbars i.e. tab bar, bookmark bar, address bar, system menu bar etc
       */
      ch: { raw: "(max-height: 600px)" },
      /**
       * Vertical monitor
       */
      vm: { raw: "(min-height: 1500px)" }
    },
    extend: {
      colors: {
        code: {
          surface: "#1e1e1e",
          foreground: "#d4d4d4",
          placeholder: "#6a6a6a"
        }
      },
      backgroundImage: {
        dividerHorizontal:
          "linear-gradient(90deg, rgba(209, 208, 208, 0.18) 0%, #D1D0D0 50.5%, rgba(209, 208, 208, 0.16) 100%)"
      },
      zIndex: {
        "app-loading": "200",
        "raised-overlay": "100",
        "raised-toast": "55"
      },
      fontSize: {
        title: "5rem",
        "2xl": "2.6rem",
        xl: "2.4rem",
        h1: "1.875rem",
        h2: "1.563rem",
        h3: "1.313rem",
        h4: "1.125rem",
        h5: "1rem",
        base: "1rem",
        b2: "0.9rem",
        b3: "0.8rem",
        b4: "0.7rem",
        b5: "0.6rem",
        lbase: "17px",
        lb2: "0.95rem"
      },
      spacing: {
        // 12-grid system
        "1/12": "8.333333%",
        "2/12": "16.666667%",
        "3/12": "25%",
        "4/12": "33.333333%",
        "5/12": "41.666667%",
        "6/12": "50%",
        "7/12": "58.333333%",
        "8/12": "66.666667%",
        "9/12": "75%",
        "10/12": "83.333333%",
        "11/12": "91.666667%",

        // 10-grid system
        "1/10": "10%",
        "2/10": "20%",
        "3/10": "30%",
        "4/10": "40%",
        "5/10": "50%",
        "6/10": "60%",
        "7/10": "70%",
        "8/10": "80%",
        "9/10": "90%"
      },
      animation: {
        "bounce-r": "bounce-r 0.3s ease-in-out",
        "bounce-l": "bounce-l 0.3s ease-in-out",
        "pulse-subtle":
          "pulse-subtle 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "slide-down": "slide-down 0.5s ease-in-out forwards",
        "slide-up": "slide-up 0.5s ease-in-out forwards",
        "open-left": "open-left 0.3s ease-in-out forwards",
        "open-right": "open-right 0.3s ease-in-out forwards",
        "close-right": "close-right 0.3s ease-in-out forwards",
        rotate45: "rotate45 0.2s forwards",
        fadeIn: "fadeIn 1s forwards",
        fadeOut: "fadeOut 0.2s forwards"
      },
      keyframes: {
        "bounce-r": {
          "40%": { transform: "translateX(10px)" },
          "60%": { transform: "translateX(5px)" },
          "100%": { transform: "translateX(0px)" }
        },
        "bounce-l": {
          "40%": { transform: "translateX(-10px)" },
          "60%": { transform: "translateX(-5px)" },
          "100%": { transform: "translateX(0px)" }
        },
        "pulse-subtle": {
          "0%, 100%": { filter: "saturate(80%)" },
          "50%": { filter: "saturate(120%)" }
        },
        "slide-down": {
          "0%": { height: "0", opacity: "0" },
          "100%": { height: "100%", opacity: "1" }
        },
        "slide-up": {
          "0%": { height: "100%", opacity: "1" },
          "100%": { height: "0", opacity: "0" }
        },
        "open-left": {
          "0%": { transform: "translateX(100%)", opacity: "0" },
          "100%": { transform: "translateX(0%)", opacity: "1" }
        },
        "open-right": {
          "0%": { transform: "translateX(-100%)", opacity: "0" },
          "100%": { transform: "translateX(0%)", opacity: "1" }
        },
        "close-right": {
          "0%": { transform: "translateX(0%)", opacity: "1" },
          "100%": { transform: "translateX(100%)", opacity: "0" }
        },
        rotate45: {
          "0%": {
            transform: "rotate(0deg)"
          },
          "100%": {
            transform: "rotate(45deg)"
          }
        },
        fadeIn: {
          "0%": {
            opacity: 0
          },
          "100%": {
            opacity: 1
          }
        },
        fadeOut: {
          "0%": {
            opacity: 1
          },
          "100%": {
            opacity: 0
          }
        }
      }
    }
  },
  darkMode: "selector",
  purge: {
    content: [
      "./lib/**/*.html",
      "./lib/**/*.svelte",
      "../../client/**/*.html",
      "../../client/**/*.svelte"
    ],
    options: {
      safelist: [
        "border-brs1",
        "border-brs2",
        "border-brs3",
        "border-aps1",
        "border-ccs1",
        "bg-ccs1",
        "bg-ccs2",
        "bg-ccs3",
        "bg-ccs4",
        "bg-ccs5",
        "bg-bgs2-striped",
        "bg-bgs3-striped",
        "styledscroll",
        "cursor-col-resize",
        "cursor-row-resize",
        "text-abg",
        ...Object.values(RIGHT_DRAWER_CLASSES).flatMap((classes) =>
          classes.split(" ")
        ),
        {
          pattern: /(from|via|to)-(.+)/
        }
        // {
        //   pattern: /ph--.*/
        // },
        // /^theme_/,
        // /^cs_.*$/,
        // /^bg-/,
        // /^text-/
      ]
    }
  },
  plugins: [
    schemePlugin,
    /** @param {{ addVariant: (name: string, definition: string) => void }} api */
    function ({ addVariant }) {
      addVariant("os-macos", ".os-macos &");
      addVariant("os-windows", ".os-windows &");
      addVariant("os-android", ".os-android &");
      addVariant("os-ios", ".os-ios &");
      addVariant("os-linux", ".os-linux &");
      addVariant("browser-safari", ".browser-safari &");
      addVariant("browser-chrome", ".browser-chrome &");
      addVariant("browser-firefox", ".browser-firefox &");
      addVariant("mac-safari", ".os-macos.browser-safari &");
      addVariant("windows-chrome", ".os-windows.browser-chrome &");
      addVariant("embed", ".embed &");
      addVariant("embed-handset", ".embed-handset &");
      addVariant("embed-tablet", ".embed-tablet &");
      addVariant("embed-ios", ".embed.os-ios &");
      addVariant("embed-macos", ".embed.os-macos &");
      addVariant("embed-windows", ".embed.os-windows &");
      addVariant("embed-android", ".embed.os-android &");
      addVariant("embed-linux", ".embed.os-linux &");
      // offset on top (otop) - for iphone and ipad - as edges default padding is ignored on SwiftUI
      addVariant("otop", ".device-portrait.embed.os-ios &");
      addVariant("otopl", ".device-landscape.embed.os-ios &");
      addVariant(
        "app-framed",
        ':is([data-app-style="semi"], [data-app-style="rounded"]) &'
      );
      addVariant("app-rounded", '[data-app-style="rounded"] &');
    }
    // require("@iconify/tailwind").addIconSelectors({
    //   prefixes: ["ph"]
    // }
    // )
  ]
};
