import type { AccessMode } from "@nucleum/datafn/resource.type";

const closeRefusals = new Map<AccessMode, Set<() => boolean>>();

/**
 * Lets what is shown in a layer refuse to close it. `refuses` runs when the
 * user closes the layer, and tells the user why when it returns true. Returns
 * the function that ends it.
 */
export function refuseLayerClose(layer: AccessMode, refuses: () => boolean) {
  const refusals = closeRefusals.get(layer) ?? new Set();
  closeRefusals.set(layer, refusals.add(refuses));
  return () => {
    refusals.delete(refuses);
  };
}

/** Whether something shown in `layer` refuses to close it now. */
export function isLayerCloseRefused(layer: AccessMode) {
  return [...(closeRefusals.get(layer) ?? [])].some((refuses) => refuses());
}
