import { render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarColumnLayout } from "@nucleum/features/calendar/calendar.type";
import ContextZonePaneScope from "@nucleum/shell/topNav/contextZone/ContextZonePaneScope.svelte";
import {
  ContextZoneLayer,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import DayTimeline from "./DayTimeline.svelte";

const reads = vi.hoisted(() => {
  /** jsdom has no animations, so the test says when the pill's own ones end. */
  const running = new Set<{ onfinish: () => void }>();
  Element.prototype.animate = (() => {
    const animation = {
      cancel: () => void running.delete(animation),
      onfinish: () => {}
    };
    running.add(animation);
    return animation;
  }) as never;
  const readers = new Set<(value: object[]) => void>();
  const state = { refreshing: false };
  return {
    /** Every signal of the timeline, in the state the test sets. */
    createSignal: () => ({
      get: () => [],
      subscribe(reader: (value: object[]) => void) {
        readers.add(reader);
        reader([]);
        return () => void readers.delete(reader);
      },
      loading: false,
      get refreshing() {
        return state.refreshing;
      },
      error: null,
      nextCursor: null,
      dispose: () => {}
    }),
    /** Ends the running animations, and the ones that these start. */
    async endAnimations() {
      while (running.size > 0) {
        const ended = [...running];
        running.clear();
        ended.forEach((animation) => animation.onfinish());
        await Promise.resolve();
      }
    },
    setRefreshing(refreshing: boolean) {
      state.refreshing = refreshing;
      readers.forEach((reader) => reader([]));
    }
  };
});

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    session: { signal: reads.createSignal },
    event: { signal: reads.createSignal },
    temporal: { resolveRangeSync: () => ({ start: 0, end: 1 }) },
    subscribeClient: () => () => {}
  }
}));
vi.mock(
  "@nucleum/shared-state/preferences/user-preferences.store",
  async () => {
    const { readable } = await import("svelte/store");
    return { userPreferences: readable({}) };
  }
);
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: () => undefined, setState: vi.fn() }
}));

/** Renders the timeline on the base page, as the calendar does. */
function renderTimeline() {
  const children = ((anchor: Comment) =>
    DayTimeline(anchor as never, {
      date: new Date(2026, 0, 5),
      layout: CalendarColumnLayout.TABS
    })) as never;
  render(ContextZonePaneScope, {
    props: { id: "calendar", layer: ContextZoneLayer.BASE, children }
  });
}

const showCalendar = () =>
  contextZone.setVisibleLayers([ContextZoneLayer.BASE]);
const coverCalendar = () =>
  contextZone.setVisibleLayers([ContextZoneLayer.OVERLAY]);
const pill = () => screen.queryByText("Refreshing");

beforeEach(() => {
  reads.setRefreshing(false);
  showCalendar();
});

afterEach(() => contextZone.setVisibleLayers(undefined));

describe("the Refreshing pill of the day timeline", () => {
  it("shows for a read in the visible calendar until the read settles", async () => {
    renderTimeline();
    expect(pill()).toBeNull();

    reads.setRefreshing(true);
    await tick();
    expect(pill()).not.toBeNull();

    await reads.endAnimations();
    reads.setRefreshing(false);
    await tick();
    expect(pill()).not.toBeNull();
    await reads.endAnimations();
    expect(pill()).toBeNull();
  });

  it("goes at once when the calendar is covered and is back with it while a read runs", async () => {
    reads.setRefreshing(true);
    renderTimeline();
    expect(pill()).not.toBeNull();
    await reads.endAnimations();

    coverCalendar();
    await tick();
    expect(pill()).toBeNull();

    showCalendar();
    await tick();
    expect(pill()).not.toBeNull();
  });

  it("goes at once when the calendar is covered while the pill moves out", async () => {
    renderTimeline();
    reads.setRefreshing(true);
    await tick();
    await reads.endAnimations();
    reads.setRefreshing(false);
    await tick();
    expect(pill()).not.toBeNull();

    coverCalendar();
    await tick();
    expect(pill()).toBeNull();
  });

  it("never shows in a covered calendar whose reads stay on refreshing", async () => {
    coverCalendar();
    renderTimeline();
    reads.setRefreshing(true);
    await tick();
    expect(pill()).toBeNull();

    showCalendar();
    await tick();
    expect(pill()).not.toBeNull();
    coverCalendar();
    await tick();
    expect(pill()).toBeNull();
    reads.setRefreshing(true);
    await tick();
    expect(pill()).toBeNull();
  });
});
