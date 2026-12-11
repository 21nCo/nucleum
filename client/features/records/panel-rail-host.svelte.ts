import { getContext, setContext, type Snippet } from "svelte";

const panelRailHostKey = Symbol("panel-rail-host");

/**
 * Where a resource page shows its view switcher rail: the page's view
 * switcher puts the rail here and the page layout renders it between the
 * body and the right panel.
 */
export class PanelRailHost {
  rail = $state<Snippet | undefined>(undefined);
}

/** Gives the components of a resource page one shared rail host. */
export function providePanelRailHost() {
  const host = new PanelRailHost();
  setContext(panelRailHostKey, host);
  return host;
}

/** The rail host of the resource page this component belongs to, if any. */
export function getPanelRailHost(): PanelRailHost | undefined {
  return getContext<PanelRailHost | undefined>(panelRailHostKey);
}
