import type { registerDevControl } from "@iterbar/controls";

/** The Dev sheet group the Nucleum app-menu scenario is listed under. */
export const APP_MENU_GROUP = "App menu";

/** The ids of the Nucleum app-menu scenario's controls. */
export const APP_MENU_CONTROL_IDS = {
  hide: "nucleum.menu.hide",
  show: "nucleum.menu.show",
  hidden: "nucleum.menu.hidden"
} as const;

/** The part of the app store the app-menu scenario reads and drives. */
export interface MenuVisibilityStore {
  subscribe(run: (state: { readonly isMenuHidden?: boolean }) => void): () => void;
  toggleMenuVisibility(isHidden?: boolean): void;
}

/**
 * Registers the app-menu scenario's dev controls: Hide and Show set the app store's menu visibility explicitly, and
 * the readout follows the store's `isMenuHidden`, including changes made by navigation. Returns the function that
 * unregisters every control and stops the readout's store subscription.
 */
export function registerIterbarDevControls(
  register: typeof registerDevControl,
  appStore: MenuVisibilityStore
): () => void {
  const disposers = [
    register(
      { id: APP_MENU_CONTROL_IDS.hide, label: "Hide app menu", group: APP_MENU_GROUP, kind: "action" },
      () => {
        appStore.toggleMenuVisibility(true);
      }
    ),
    register(
      { id: APP_MENU_CONTROL_IDS.show, label: "Show app menu", group: APP_MENU_GROUP, kind: "action" },
      () => {
        appStore.toggleMenuVisibility(false);
      }
    ),
    register(
      { id: APP_MENU_CONTROL_IDS.hidden, label: "App menu hidden", group: APP_MENU_GROUP, kind: "value" },
      (emit) => {
        let last: boolean | undefined;
        return appStore.subscribe((state) => {
          const hidden = state.isMenuHidden === true;
          if (hidden === last) return;
          last = hidden;
          emit(hidden);
        });
      }
    )
  ];
  return () => {
    for (const dispose of [...disposers].reverse()) dispose();
  };
}
