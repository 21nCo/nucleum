import "@iterbar/vite/client";

if (__ITERBAR_DEV_CONTROLS__) {
  void Promise.all([
    import("@iterbar/controls"),
    import("@nucleum/shared-state/app-context/app.store"),
    import("./iterbar-dev-controls")
  ]).then(([{ registerDevControl }, { appStore }, { registerIterbarDevControls }]) => {
    const dispose = registerIterbarDevControls(registerDevControl, appStore);
    import.meta.hot?.dispose(dispose);
  });
}
