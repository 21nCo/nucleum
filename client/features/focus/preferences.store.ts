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
import { datafn } from "@nucleum/datafn/datafn.store";
import type { DatafnSignal } from "@datafn/core";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

const focusReads = [
  Resource.pointSessionSnapshotv2,
  Resource.sessionFocusItems,
  Resource.pointronPreferences
] as const;
type FocusRead = (typeof focusReads)[number];
let focusNamespace = datafn.currentNamespace();
let focusAccount = 0;
const pendingFocusReads = new Set<FocusRead>();

function scopeFocusReads() {
  const namespace = datafn.currentNamespace();
  if (namespace === focusNamespace) return;
  pendingFocusReads.clear();
  if (focusNamespace !== undefined) {
    for (const resource of focusReads) pendingFocusReads.add(resource);
  }
  focusNamespace = namespace;
  focusAccount++;
}

/** Tracks each Focus store's first successful read for the current account. */
export function watchFocusRead<T>(
  resource: FocusRead,
  signal: DatafnSignal<T>,
  load: (value: T | undefined) => void
) {
  return signal.subscribe((value) => {
    scopeFocusReads();
    const account = focusAccount;
    const failed = !signal.loading && !!signal.error;
    load(pendingFocusReads.has(resource) && failed ? undefined : value);
    if (account === focusAccount && !signal.loading && !failed && value !== undefined)
      pendingFocusReads.delete(resource);
  });
}

/** Indicates whether background updates may write without prompting the user. */
export function isFocusWriteReady() {
  scopeFocusReads();
  return pendingFocusReads.size === 0;
}

/** Identifies an admitted action across awaits and calls into other Focus stores. */
export type FocusWrite = () => boolean;

/** Refuses a save during account reads or admits it for the current account. */
export function beginFocusWrite(message?: string | false): FocusWrite | undefined {
  if (!isFocusWriteReady()) {
    if (message !== false) toasts.error(message);
    return;
  }
  const account = focusAccount;
  return () => {
    scopeFocusReads();
    return account === focusAccount;
  };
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

watchFocusRead(Resource.pointronPreferences, pointronPreferencesSignal, (value) => {
  pointronPreferencesLocal.set(normalizePointronPreferences(value));
});

function mergePreferences(patch: Partial<IPointronPreferences>, isPersist = true) {
  pointronPreferencesLocal.update((current) =>
    normalizePointronPreferences({ ...current, ...patch })
  );
  if (isPersist) return datafn.kv.merge(Resource.pointronPreferences, patch);
}

/** Shared focus preferences persisted under the existing Pointron resource key. */
export const pointronPreferences = {
  subscribe: pointronPreferencesLocal.subscribe,
  get() {
    return get(pointronPreferencesLocal);
  },
  loader(data: IPointronPreferences) {
    if (!beginFocusWrite()) return;
    const value = normalizePointronPreferences(data);
    pointronPreferencesLocal.set(value);
    return datafn.kv.set(Resource.pointronPreferences, value);
  },
  async set(newValue: IPointronPreferences) {
    if (!beginFocusWrite()) return;
    const value = normalizePointronPreferences(newValue);
    if (value.horizonsWithTarget) {
      value.horizonTargets = value.horizonTargets?.filter((x) =>
        value.horizonsWithTarget?.some((y) => y === x.scale)
      );
    }
    pointronPreferencesLocal.set(value);
    return datafn.kv.set(Resource.pointronPreferences, value);
  },
  resetHorizonChartConfiguration() {
    this.modify({ horizonCharts: defaultHorizonChartConfiguration });
  },
  async updatePreset(preset: SessionComposition) {
    if (!beginFocusWrite()) return;
    const { presets } = this.get();
    if (!presets.some(({ id }) => id === preset.id)) return;
    return mergePreferences({
      presets: presets.map((current) => current.id === preset.id ? preset : current)
    });
  },
  async removePreset(presetId: string) {
    if (!beginFocusWrite()) return;
    return mergePreferences({
      presets: this.get().presets.filter(({ id }) => id !== presetId)
    });
  },
  async addPreset(preset: SessionComposition, write = beginFocusWrite()) {
    if (!write) return;
    return mergePreferences({ presets: [...this.get().presets, preset] });
  },

  async setSeedManualEntryQuickDurations() {
    return this.modify({
      manualEntryQuickDurations: [10, 15, 30, 60, 120]
    });
  },

  async updateManualEntryQuickDurations(durations: number[]) {
    return this.modify({ manualEntryQuickDurations: durations });
  },

  modify(
    patch: Partial<IPointronPreferences> | ((current: IPointronPreferences) => Partial<IPointronPreferences>),
    params: { isPersist?: boolean } = { isPersist: true }
  ) {
    if (params.isPersist !== false && !beginFocusWrite()) return;
    return mergePreferences(typeof patch === "function" ? patch(this.get()) : patch, params.isPersist !== false);
  },

  destroy() {
    pointronPreferencesSignal.dispose();
  }
};
