/**
 * Gives jsdom a `matchMedia` that matches nothing. Import it before any
 * component: some modules read media queries while they load.
 */
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
});

export {};
