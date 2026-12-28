import { Resource } from "@nucleum/datafn/resource.enum";
import { get, writable } from "svelte/store";
import type {
  IKeyboardShortcut,
  IKeyboardShortcutsStore
} from "@21n/ui/elements/keyboard/shortcut.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { resolveModifiers } from "@21n/ui/elements/keyboard/shortcut.utils";
import context from "@nucleum/client/runtime/context.store";
import { OperatingSystem } from "@nucleum/client/runtime/context.type";
import { requireShortcutHost } from "./shortcut-host";
import { replacer } from "@21n/shared-utils/json.utils";
import { datafn } from "@nucleum/datafn/datafn.store";
import type { OptimisticKvEntries } from "@nucleum/datafn/optimisticKv.type";
import {
  acknowledgeOptimisticKvEntries,
  addOptimisticKvEntries,
  applyOptimisticKvEntries,
  removeOptimisticKvEntries
} from "@nucleum/datafn/optimisticKv.utils";
import { notifyElementShortcutsChanged } from "@21n/ui/hosts/shortcut-host";
import { isSingleKeyShortcutBlocked } from "@nucleum/shared-state/preferences/single-key-shortcuts";

const keyboardShortcutsSignal = datafn.kv.signal<IKeyboardShortcutsStore>(
  Resource.keyboardShortcuts,
  { defaultValue: {} }
);
const keyboardShortcutsLocal = writable<IKeyboardShortcutsStore>({});
let pendingShortcuts: OptimisticKvEntries = new Map();
let shortcutNamespace = datafn.currentNamespace?.();
let savedShortcuts: IKeyboardShortcutsStore = {};
let reconciliationRevision = 0;

function scopePendingShortcuts() {
  const namespace = datafn.currentNamespace?.();
  if (namespace === shortcutNamespace) return;
  shortcutNamespace = namespace;
  pendingShortcuts = new Map();
  savedShortcuts = {};
}

function refreshShortcuts() {
  keyboardShortcutsLocal.set(
    applyOptimisticKvEntries(savedShortcuts, pendingShortcuts)
  );
  notifyElementShortcutsChanged();
}

/** Applies a DataFn snapshot while keeping writes it has yet to acknowledge. */
function applyShortcutSnapshot(value: IKeyboardShortcutsStore) {
  scopePendingShortcuts();
  reconciliationRevision++;
  acknowledgeOptimisticKvEntries(pendingShortcuts, value);
  savedShortcuts = value;
  refreshShortcuts();
}

keyboardShortcutsSignal.subscribe((value) => applyShortcutSnapshot(value ?? {}));

/** Reads back a completed write when the live signal has yet to acknowledge it. */
async function reconcileShortcutSave(pending: OptimisticKvEntries) {
  const revision = ++reconciliationRevision;
  try {
    const persisted = await datafn.kv.get<IKeyboardShortcutsStore>(
      Resource.keyboardShortcuts
    );
    scopePendingShortcuts();
    if (pending !== pendingShortcuts || revision !== reconciliationRevision)
      return;
    savedShortcuts = persisted ?? {};
    refreshShortcuts();
  } catch {
    logger.error("Could not read saved keyboard shortcuts");
  }
}

export const keyboardShortcuts = {
  subscribe: keyboardShortcutsLocal.subscribe,
  get() {
    return get(keyboardShortcutsLocal);
  },
  saveShortcut(action: string, shortcut: IKeyboardShortcut) {
    return this.modify({ [action]: shortcut });
  },

  loader(data: IKeyboardShortcutsStore) {
    pendingShortcuts = new Map();
    applyShortcutSnapshot(data);
    return datafn.kv.set(Resource.keyboardShortcuts, data);
  },

  async modify(n: Partial<IKeyboardShortcutsStore>) {
    scopePendingShortcuts();
    const pending = pendingShortcuts;
    const tokens = addOptimisticKvEntries(pending, n);
    refreshShortcuts();
    let saved = false;
    try {
      const result = await datafn.kv.merge(Resource.keyboardShortcuts, n);
      saved = result?.ok === true;
      return result;
    } finally {
      scopePendingShortcuts();
      if (pending === pendingShortcuts) {
        const unacknowledged = saved
          ? Object.entries(n).filter(
              (entry): entry is [string, IKeyboardShortcut] => {
                const [action, shortcut] = entry;
                return (
                  shortcut !== undefined &&
                  (pending
                    .get(action)
                    ?.some((item) => item.token === tokens.get(action)) ?? false)
                );
              }
            )
          : [];
        removeOptimisticKvEntries(pending, tokens);
        if (unacknowledged.length) {
          savedShortcuts = {
            ...savedShortcuts,
            ...Object.fromEntries(unacknowledged)
          };
        }
        refreshShortcuts();
        if (unacknowledged.length) await reconcileShortcutSave(pending);
      }
    }
  },

  fetchKeyMap(): (IKeyboardShortcut & { action: string })[] {
    let defaultKeyMap = requireShortcutHost().defaults;
    const ctx = get(context);
    if (ctx.os === OperatingSystem.WINDOWS) {
      defaultKeyMap = replacer(defaultKeyMap, { Meta: "Control" });
    }
    return Object.entries({ ...defaultKeyMap, ...this.get() })
      .map(([action, shortcut]) => ({
        action,
        prefix: shortcut?.prefix,
        key: shortcut?.key,
        code: shortcut?.code,
        modifiers: shortcut?.modifiers
      }))
      .filter((x: any) => x.key);
  },

  fetchConfiguratbleShortcuts() {
    const configurableShortcuts = requireShortcutHost().configurableActions();
    return this.fetchKeyMap().filter((x) =>
      configurableShortcuts?.includes(x.action)
    );
  },

  resolveShortcutForAction(action: string) {
    const keyMap = this.fetchKeyMap();
    const shortcut = keyMap.find((s: any) => s.action === action);
    return shortcut;
  },

  /**
   * Resolves the shortcut for a key press. With `prefix`, only chords started
   * by that prefix key match; without it, only shortcuts without a prefix do.
   * With `isRegistered`, shortcuts whose action it rejects (a command the
   * product does not register) are skipped.
   */
  resolveShortcut(
    event: KeyboardEvent,
    {
      prefix,
      isRegistered
    }: { prefix?: string; isRegistered?: (action: string) => boolean } = {}
  ) {
    if (!event?.key) return { shortcut: undefined, modifiers: [] };
    const modifiers = resolveModifiers(event);
    const keyMap = this.fetchKeyMap();
    const shortcut = keyMap.find(
      (s) =>
        this.checkShortcut(event, s, prefix) &&
        (isRegistered?.(s.action) ?? true)
    );
    logger.log({ event, modifiers, shortcut, keyMap });
    return { shortcut, modifiers };
  },

  checkShortcut(
    event: KeyboardEvent,
    shortcut: string | IKeyboardShortcut,
    prefix?: string
  ) {
    try {
      if (typeof shortcut === "string") {
        const keyMap = this.fetchKeyMap();
        const result = keyMap.find((s: any) => s.action === shortcut);
        if (!result) return false;
        shortcut = result;
      }
      const { key, code, modifiers } = shortcut;
      if (
        (shortcut.prefix?.toLowerCase() ?? undefined) !==
        (prefix?.toLowerCase() ?? undefined)
      )
        return false;
      const eventKey = event.key;
      const eventCode = event.code;
      const eventModifiers = resolveModifiers(event);
      if (code && code.toLowerCase() !== eventCode.toLowerCase()) return false;
      else if (!code && key.toLowerCase() !== eventKey.toLowerCase())
        return false;
      if (modifiers && modifiers.length !== eventModifiers.length) return false;
      return (
        (modifiers &&
          modifiers.every((m: any) => eventModifiers.includes(m))) ||
        (!modifiers && eventModifiers.length === 0)
      );
    } catch (error) {
      logger.error({ error, shortcut, event });
      return false;
    }
  },

  /**
   * Whether a key press matches a shortcut a page or component listens for,
   * as `checkShortcut` does, except that a press without Cmd, Ctrl or Option
   * matches nothing while single-key shortcuts are off.
   */
  checkPageShortcut(event: KeyboardEvent, shortcut: string | IKeyboardShortcut) {
    if (isSingleKeyShortcutBlocked(event)) return false;
    return this.checkShortcut(event, shortcut);
  },

  destroy() {
    keyboardShortcutsSignal.dispose();
  }
};

export type KeyboardShortcutsStoreType = typeof keyboardShortcuts;
