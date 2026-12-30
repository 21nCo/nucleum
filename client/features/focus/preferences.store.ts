import { get, writable } from "svelte/store";

import { Resource } from "@nucleum/datafn/resource.enum";
import { TimerMode } from "@nucleum/features/focus/timerMode.enum";
import {
  SessionCompositionType,
  type SessionComposition,
  BreakCompositionType
} from "@nucleum/features/focus/sessionComposition.type";
import { ChartType } from "@21n/ui/compositions/charts/analytics.type";
import { TimePeriodType, TimeScale } from "@21n/shared-utils/datetime/period.type";
import { Layout } from "@nucleum/shell/layout-mode.type";
import type {
  HorizonChart,
  IPointronPreferences
} from "@nucleum/features/focus/preferences.type";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { datafn, signedOutDatafnNamespace } from "@nucleum/datafn/datafn.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { ErrorMessage } from "@nucleum/shared-state/notifications/error.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import type { DatafnSignal } from "@datafn/core";

let accountSession = { namespace: datafn.currentNamespace() };
let isReloadNeeded = false;
const unread = new Set<Resource>();
const reloads = new Map<Resource, () => void>();
const retries = new Map<Resource, () => void>();
const afterReads = new Map<Resource, () => void>();

/** Identifies the current Focus account session across connection changes. */
export function getFocusAccountSession() {
  const namespace = datafn.currentNamespace();
  if (namespace === accountSession.namespace) return accountSession;
  unread.clear();
  afterReads.clear();
  isReloadNeeded = false;
  if (accountSession.namespace !== undefined)
    for (const key of reloads.keys()) unread.add(key);
  accountSession = { namespace };
  return accountSession;
}

/**
 * Loads a Focus store from its signal. Saves of all Focus stores open once each
 * has read the new account; what a refused save left on screen is then replaced.
 * `isFresh` marks an account's first value and such a replacement.
 */
export function loadFocusStore<T>(
  key: Resource,
  signal: DatafnSignal<T>,
  load: (value: T | undefined, isFresh: boolean) => void
) {
  let saved: T | undefined;
  reloads.set(key, () => load(structuredClone(saved), true));
  const receive = (value: T) => {
    getFocusAccountSession();
    const isFresh = unread.has(key);
    if (isFresh && (signal.loading ? value !== undefined : signal.error)) return;
    if (unread.size) saved = structuredClone(value);
    const didRead = isFresh && value !== undefined;
    if (didRead) unread.delete(key);
    load(value, isFresh);
    if (!didRead || unread.size) return;
    if (isReloadNeeded) {
      isReloadNeeded = false;
      for (const [loadedKey, reload] of reloads) {
        if (loadedKey !== key) reload();
      }
    }
    const actions = [...afterReads.values()];
    afterReads.clear();
    for (const action of actions) action();
  };
  let unsubscribe = signal.subscribe(receive);
  retries.set(key, () => {
    if (signal.loading || !signal.error) return;
    unsubscribe();
    unsubscribe = signal.subscribe(receive);
  });
}

/** Runs a store's `action` once the current account can save. A later one replaces it. */
export function runAfterFocusReads(key: Resource, action: () => void) {
  afterReads.set(key, action);
}

/** Whether Focus may save yet. Shows the message for a failed save if not, unless quiet. */
export function canSaveFocus(isQuiet = false) {
  const { namespace } = getFocusAccountSession();
  if (!unread.size && namespace !== signedOutDatafnNamespace) return true;
  if (isQuiet) return false;
  isReloadNeeded = true;
  toasts.trigger({
    id: "focus-save-refused",
    message: ErrorMessage.DEFAULT,
    type: AlertType.ERROR
  });
  for (const key of unread) retries.get(key)?.();
  return false;
}

/** Identifies a local save refusal while the account's Focus reads are pending. */
export const focusReadPendingError = Object.freeze({
  code: "ACCOUNT_MISMATCH",
  message: "Focus is not read yet"
});

/** Sends a Focus save, or answers like a refused one until the account's first reads. */
export function saveFocus<T>(send: () => Promise<T>, isQuiet = false) {
  if (canSaveFocus(isQuiet)) return send();
  return Promise.resolve({ ok: false, error: focusReadPendingError } as T);
}

function generateSeedPresets(): SessionComposition[] {
  return [
    {
      id: generateSimpleRandomId(),
      type: SessionCompositionType.POMODORO,
      numberOfFocusRounds: 4,
      focusDuration: 28 * 60,
      breakDuration: 2 * 60,
      totalDuration: 0,
      breakReminder: 600,
      numberOfBreaks: 1,
      name: "Sample preset 1",
      breakType: BreakCompositionType.PREDEFINED
    },
    {
      id: generateSimpleRandomId(),
      type: SessionCompositionType.POMODORO,
      numberOfFocusRounds: 3,
      focusDuration: 10 * 60,
      breakDuration: 2 * 60,
      totalDuration: 0,
      breakReminder: 600,
      numberOfBreaks: 1,
      name: "Sample focus preset 2",
      breakType: BreakCompositionType.PREDEFINED
    },
    {
      id: generateSimpleRandomId(),
      type: SessionCompositionType.TOTAL_DURATION,
      focusDuration: 0,
      breakDuration: 10 * 60,
      totalDuration: 10 * 60 * 60,
      numberOfBreaks: 9,
      breakReminder: 600,
      name: "Sample preset 3",
      breakType: BreakCompositionType.PREDEFINED
    }
  ];
}

export const defaultHorizonChartConfiguration: HorizonChart[] = [
  {
    id: "topleft",
    period: {
      scale: TimeScale.DAYS,
      value: {
        type: TimePeriodType.RELATIVE,
        param: -1
      }
    },
    type: ChartType.PIE
  },
  {
    id: "topright",
    period: {
      scale: TimeScale.DAYS,
      value: {
        type: TimePeriodType.RELATIVE,
        param: 0
      }
    },
    type: ChartType.PIE
  },
  {
    id: "bottomleft",
    period: {
      scale: TimeScale.DAYS,
      value: {
        type: TimePeriodType.RELATIVE,
        param: -7
      }
    },
    type: ChartType.STACKEDBAR
  },
  {
    id: "bottomright",
    period: {
      scale: TimeScale.MONTHS,
      value: {
        type: TimePeriodType.RELATIVE,
        param: -6
      }
    },
    type: ChartType.STACKEDBAR
  }
];

const userLocalPreferencesId = Resource.pointronPreferences;
export const seedLocalPreferences: IPointronPreferences = {
  isEnableAgeCounter: false,
  extendDuration: 5,
  presets: generateSeedPresets(),
  isEnableAutoStartInterval: true,
  isEnableAutoPiP: false,
  isIncludeBreakInAnalytics: false,
  timerMode: TimerMode.JOURNAL,
  appMenu: [],
  manualEntryQuickDurations: [5, 10, 15, 30, 60],
  horizonCharts: defaultHorizonChartConfiguration,
  horizonsWithTarget: [],
  horizonTargets: [],
  breakReminder: 60 * 30,
  uiStates: {
    all: {
      quickFocusLayout: Layout.LIST,
      advancedComposeType: SessionCompositionType.POMODORO,
      advancedMode: 0
    },
    desktop: {
      quickFocusLayout: Layout.LIST,
      advancedComposeType: SessionCompositionType.POMODORO,
      advancedMode: 0
    },
    portrait: {
      quickFocusLayout: Layout.GRID,
      advancedComposeType: SessionCompositionType.POMODORO,
      advancedMode: 0
    }
  }
};

const pointronPreferencesSignal = datafn.kv.signal<IPointronPreferences>(
  Resource.pointronPreferences,
  { defaultValue: seedLocalPreferences }
);
const pointronPreferencesLocal = writable<IPointronPreferences>(
  normalizePointronPreferences(seedLocalPreferences)
);

type LegacySessionComposition = SessionComposition & {
  goals?: SessionComposition["objectives"];
};

function normalizeSessionComposition(
  preset: LegacySessionComposition
): SessionComposition {
  const { goals, ...currentPreset } = preset;
  return {
    ...currentPreset,
    objectives: currentPreset.objectives ?? goals,
    additional: currentPreset.additional?.map((item) =>
      normalizeSessionComposition(item as LegacySessionComposition)
    )
  };
}

function normalizePointronPreferences(data?: Partial<IPointronPreferences>) {
  const value = {
    ...seedLocalPreferences,
    ...(data ?? {})
  };
  if (!value.uiStates) value.uiStates = seedLocalPreferences.uiStates;
  if (!value.presets) value.presets = generateSeedPresets();
  value.presets = value.presets.map((preset) =>
    normalizeSessionComposition(preset as LegacySessionComposition)
  );
  return value;
}

loadFocusStore(Resource.pointronPreferences, pointronPreferencesSignal, (value) =>
  pointronPreferencesLocal.set(normalizePointronPreferences(value))
);

/** Shared focus preferences persisted under the existing Pointron resource key. */
export const pointronPreferences = {
  subscribe: pointronPreferencesLocal.subscribe,
  get() {
    return get(pointronPreferencesLocal);
  },
  loader(data: IPointronPreferences) {
    pointronPreferencesLocal.set(normalizePointronPreferences(data));
    return saveFocus(() =>
      datafn.kv.set(
        Resource.pointronPreferences,
        normalizePointronPreferences(data)
      )
    );
  },
  async set(newValue: IPointronPreferences) {
    const value = normalizePointronPreferences(newValue);
    if (value.horizonsWithTarget) {
      value.horizonTargets = value.horizonTargets?.filter((x) =>
        value.horizonsWithTarget?.some((y) => y === x.scale)
      );
    }
    pointronPreferencesLocal.set(value);
    return saveFocus(() => datafn.kv.set(Resource.pointronPreferences, value));
  },
  resetHorizonChartConfiguration() {
    this.modify({ horizonCharts: defaultHorizonChartConfiguration });
  },
  async updatePreset(preset: SessionComposition) {
    let m = this.get();
    let n = m.presets;
    let currentPresetIndex = n.findIndex((p) => p.id == preset.id);
    let presetsToRight = n.slice(currentPresetIndex + 1);
    n = n.slice(0, currentPresetIndex);
    n = [...n, preset];
    n = n.concat(presetsToRight);
    return this.modify({ presets: n });
  },
  async removePreset(presetId: string) {
    let m = this.get();
    let n = m.presets;
    n = n.filter((x: SessionComposition) => x.id != presetId);
    return this.modify({ presets: n });
  },
  async addPreset(preset: SessionComposition) {
    let m = this.get();
    m.presets.push(preset);
    return this.modify({ presets: m.presets });
  },

  async setSeedManualEntryQuickDurations() {
    if (!canSaveFocus(true)) {
      runAfterFocusReads(Resource.pointronPreferences, () => {
        const saved = pointronPreferencesSignal.get()?.manualEntryQuickDurations;
        if (saved?.length === 0) void this.setSeedManualEntryQuickDurations();
      });
    }
    return this.modify(
      { manualEntryQuickDurations: [10, 15, 30, 60, 120] },
      { isQuiet: true }
    );
  },

  async updateManualEntryQuickDurations(durations: number[]) {
    return this.modify({ manualEntryQuickDurations: durations });
  },

  modify(
    n: Partial<IPointronPreferences>,
    params: { isPersist?: boolean; isQuiet?: boolean } = { isPersist: true }
  ) {
    pointronPreferencesLocal.update((current) =>
      normalizePointronPreferences({ ...current, ...n })
    );
    if (params.isPersist === false) return;
    return saveFocus(
      () => datafn.kv.merge(Resource.pointronPreferences, n),
      params.isQuiet
    );
  },

  destroy() {
    pointronPreferencesSignal.dispose();
  }
};
