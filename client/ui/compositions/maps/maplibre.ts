let ready: Promise<typeof import("maplibre-gl")> | undefined;

/** Loads MapLibre, the worker URL and CSS once before rendering any map. */
export function loadMaplibre() {
  ready ??= load().catch((error) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

async function load() {
  const [maplibre, { default: workerUrl }, { default: stylesheetUrl }] =
    await Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
      import("maplibre-gl/dist/maplibre-gl.css?url")
    ]);
  await new Promise<void>((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = stylesheetUrl;
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error("Could not load the MapLibre stylesheet"));
    };
    document.head.append(link);
  });
  if (maplibre.getWorkerUrl() !== workerUrl) {
    maplibre.setWorkerUrl(workerUrl);
  }
  return maplibre;
}
