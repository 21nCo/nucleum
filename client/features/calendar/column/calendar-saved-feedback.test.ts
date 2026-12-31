import "@tests/fixtures/match-media";
import { cleanup, render } from "@testing-library/svelte";
import { getContext, tick } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";

const content = vi.hoisted(() => ({ context: undefined as unknown }));

vi.mock("@nucleum/features/calendar/column/CalendarNotesPanel.svelte", () => ({
  default: () => {
    content.context = getContext(Context.CALENDAR_CONTENT);
  }
}));

import MemotronTempCalendarColumn from "./MemotronTempCalendarColumn.svelte";

const publish = (event: string) =>
  (content.context as { publish(event: string): void }).publish(event);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("takes Saved! away with the next keystroke and shows it again once that is saved", async () => {
  vi.useFakeTimers();
  const { container } = render(MemotronTempCalendarColumn, {
    props: { date: new Date(2026, 0, 5), scale: TimeScaleUnit.DAY }
  });
  const showSaved = async () => {
    publish("success");
    await vi.advanceTimersByTimeAsync(1_600);
    expect(container.textContent).toContain("Saved!");
  };
  await showSaved();
  publish("start");
  await tick();
  expect(container.textContent).not.toContain("Saved!");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(container.textContent).not.toContain("Saved!");

  await showSaved();
});

it("drops the retry message of a note that closed", async () => {
  const { container } = render(MemotronTempCalendarColumn, {
    props: { date: new Date(2026, 0, 5), scale: TimeScaleUnit.DAY }
  });
  publish("retrying");
  await tick();
  expect(container.textContent).toContain("not saved yet");
  publish("closed");
  await tick();
  expect(container.textContent).not.toContain("not saved yet");
});
