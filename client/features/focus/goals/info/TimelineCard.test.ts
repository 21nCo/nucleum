import "@tests/fixtures/match-media";
import { cleanup, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { TimeScale } from "@21n/shared-utils/datetime/period.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { ActiveObjectiveStore } from "../goal.store";
import TimelineCard from "./TimelineCard.svelte";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@nucleum/datafn/datafn.store", async (load) => {
  const actual = await load<typeof import("@nucleum/datafn/datafn.store")>();
  const datafn = Object.create(actual.datafn, { objective: { value: { mutate } } });
  return { ...actual, datafn };
});

afterEach(() => {
  cleanup();
  mutate.mockReset();
  vi.restoreAllMocks();
});

it.each(["refusal", "throw"])("attempts the default scale once per date range after a save %s", async (failure) => {
  const error = new Error("Test scale save refused");
  const refuse = async () => {
    if (failure === "throw") throw error;
    return { ok: false, error };
  };
  mutate.mockResolvedValue({ ok: true }).mockImplementationOnce(refuse);
  const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
  const startDate = new Date("2026-03-01T00:00:00Z");
  const endDate = new Date("2026-03-29T00:00:00Z");
  function openCard() {
    const objective = new ActiveObjectiveStore(`objective:test-timeline-${failure}`);
    objective.update((value) => ({ ...value, startDate, endDate }));
    const modify = vi.spyOn(objective, "modify");
    const { unmount } = render(TimelineCard, { props: { objective } });
    return { objective, modify, unmount };
  }

  const first = openCard();
  await expect(first.modify.mock.results[0].value).rejects.toBe(error);
  await tick();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(first.modify).toHaveBeenCalledWith({ spanScale: TimeScale.WEEKS });
  expect(first.objective.get().spanScale).toBeUndefined();
  expect(screen.getByText("4 weeks")).toBeVisible();
  expect(screen.getByRole("button", { name: "weeks" })).toBeVisible();
  expect(logError).toHaveBeenCalledTimes(1);
  first.unmount();

  const reopened = openCard();
  await tick();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("4 weeks")).toBeVisible();
  expect(screen.getByRole("button", { name: "weeks" })).toBeVisible();

  mutate.mockImplementationOnce(refuse);
  reopened.objective.update((value) => ({
    ...value,
    endDate: new Date("2026-04-05T00:00:00Z")
  }));
  await tick();
  await expect(reopened.modify.mock.results[0].value).rejects.toBe(error);
  await tick();
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(reopened.modify).toHaveBeenCalledWith({ spanScale: TimeScale.WEEKS });
  expect(reopened.objective.get().spanScale).toBeUndefined();
  expect(screen.getByText("5 weeks")).toBeVisible();
  expect(screen.getByRole("button", { name: "weeks" })).toBeVisible();
  expect(logError).toHaveBeenCalledTimes(2);
});
