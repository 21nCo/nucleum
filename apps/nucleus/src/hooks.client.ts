import "@iterbar/vite/client";

if (__ITERBAR_DEV_CONTROLS__) {
  let disposed = false;
  let unregister: (() => void) | undefined;
  const dispose = () => {
    disposed = true;
    unregister?.();
  };
  import.meta.hot?.dispose(dispose);

  void Promise.all([
    import("@iterbar/controls"),
    import("@nucleum/shared-state/app-context/app.store"),
    import("./iterbar-dev-controls")
  ]).then(([{ registerDevControl }, { appStore }, { registerIterbarDevControls }]) => {
    if (disposed) return;
    unregister = registerIterbarDevControls(registerDevControl, appStore);
  });
}
