import { getContext, setContext, type Snippet } from "svelte";

const panelHeaderHostKey = Symbol("panel-header-host");

/**
 * Where a resource page shows its view switcher at a wide width: the page's
 * view switcher puts the header here and the page layout renders it on top
 * of the right panel.
 */
export class PanelHeaderHost {
  header = $state<Snippet | undefined>(undefined);
}

/** Gives the components of a resource page one shared panel header host. */
export function providePanelHeaderHost() {
  const host = new PanelHeaderHost();
  setContext(panelHeaderHostKey, host);
  return host;
}

/** The panel header host of the resource page this component belongs to, if any. */
export function getPanelHeaderHost(): PanelHeaderHost | undefined {
  return getContext<PanelHeaderHost | undefined>(panelHeaderHostKey);
}
