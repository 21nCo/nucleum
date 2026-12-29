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

/** Holds actions until this Focus store has loaded the account they belong to. */
export function focusAccountWrites<T>(
  signal: DatafnSignal<T>,
  failureMessage?: string
) {
  let namespace = datafn.currentNamespace();
  let accountChange = 0;
  let firstRead: { ready: Promise<boolean>; settle: (ok: boolean) => void } | undefined;

  function scopeRead() {
    const current = datafn.currentNamespace();
    if (current === namespace) return;
    firstRead?.settle(false);
    accountChange++;
    if (namespace !== undefined) {
      let settle!: (ok: boolean) => void;
      const ready = new Promise<boolean>((resolve) => { settle = resolve; });
      firstRead = { ready, settle };
    } else {
      firstRead = undefined;
    }
    namespace = current;
  }

  return {
    subscribe(load: (value: T | undefined) => void) {
      return signal.subscribe((value) => {
        scopeRead();
        const read = firstRead;
        const failed = !signal.loading && !!signal.error;
        load(read && failed ? undefined : value);
        if (!read || read !== firstRead || signal.loading) return;
        if (failed) read.settle(false);
        else if (value !== undefined) {
          firstRead = undefined;
          read.settle(true);
        }
      });
    },
    run<TResult>(write: (waitedForAccount: boolean) => TResult) {
      scopeRead();
      if (!firstRead) return Promise.resolve(write(false));
      const requestedAccount = accountChange;
      return firstRead.ready.then((ready) => {
        scopeRead();
        if (ready && requestedAccount === accountChange) return write(true);
        toasts.error(failureMessage);
      });
    }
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

const accountWrites = focusAccountWrites(pointronPreferencesSignal);
accountWrites.subscribe((value) => {
  pointronPreferencesLocal.set(normalizePointronPreferences(value));
});

/** Shared focus preferences persisted under the existing Pointron resource key. */
export const pointronPreferences = {
  subscribe: pointronPreferencesLocal.subscribe,
  get() {
    return get(pointronPreferencesLocal);
  },
  loader(data: IPointronPreferences) {
    return accountWrites.run(() => {
      const value = normalizePointronPreferences(data);
      pointronPreferencesLocal.set(value);
      return datafn.kv.set(Resource.pointronPreferences, value);
    });
  },
  async set(newValue: IPointronPreferences) {
    return accountWrites.run(() => {
      const value = normalizePointronPreferences(newValue);
      if (value.horizonsWithTarget) {
        value.horizonTargets = value.horizonTargets?.filter((x) =>
          value.horizonsWithTarget?.some((y) => y === x.scale)
        );
      }
      pointronPreferencesLocal.set(value);
      return datafn.kv.set(Resource.pointronPreferences, value);
    });
  },
  resetHorizonChartConfiguration() {
    this.modify({ horizonCharts: defaultHorizonChartConfiguration });
  },
  async updatePreset(preset: SessionComposition) {
    return accountWrites.run(() => {
      const { presets } = this.get();
      if (!presets.some(({ id }) => id === preset.id)) return;
      return this.modify({
        presets: presets.map((current) => current.id === preset.id ? preset : current)
      });
    });
  },
  async removePreset(presetId: string) {
    return accountWrites.run(() => this.modify({
      presets: this.get().presets.filter(({ id }) => id !== presetId)
    }));
  },
  async addPreset(preset: SessionComposition) {
    return accountWrites.run(() => this.modify({ presets: [...this.get().presets, preset] }));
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
    patch: Partial<IPointronPreferences>,
    params: { isPersist?: boolean } = { isPersist: true }
  ) {
    const modify = () => {
      pointronPreferencesLocal.update((current) =>
        normalizePointronPreferences({ ...current, ...patch })
      );
      if (params.isPersist !== false) {
        return datafn.kv.merge(Resource.pointronPreferences, patch);
      }
    };
    if (params.isPersist === false) return modify();
    return accountWrites.run(modify);
  },

  destroy() {
    pointronPreferencesSignal.dispose();
  }
};
