import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveObjectiveStore } from "../goal.store";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import GoalInfoPanel from "./GoalInfoPanel.svelte";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@nucleum/datafn/datafn.store", async (original) => {
  const actual = await original<typeof import("@nucleum/datafn/datafn.store")>();
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) => key === "objective" ? { mutate } : Reflect.get(target, key)
    })
  };
});

vi.mock("svelte/transition", async (original) => ({
  ...await original<typeof import("svelte/transition")>(),
  fly: () => ({ duration: 0 })
}));

afterEach(() => {
  cleanup();
  mutate.mockReset();
  vi.restoreAllMocks();
});

it("reports a failed objective status save", async () => {
  const objective = new ActiveObjectiveStore("objective:test-status");
  objective.update((value) => ({ ...value, label: "Test objective", status: "NOT_STARTED" }));
  mutate.mockResolvedValueOnce({ ok: false, error: { message: "Test status save refused" } });
  const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
  render(GoalInfoPanel, { props: { objective } });
  const statusRow = screen.getByText("Not started").parentElement?.parentElement;
  await fireEvent.click(statusRow!.querySelectorAll("button")[2]);
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("Couldn't save objective status"));
  expect(objective.get().status).toBe("NOT_STARTED");
});

it("rolls back only the fields belonging to a refused objective save", async () => {
  const objective = new ActiveObjectiveStore("objective:test-status-rollback");
  objective.update((value) => ({ ...value, label: "Before", status: "NOT_STARTED" }));
  let rejectStatus = (_error: Error) => {};
  mutate.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectStatus = reject; }));
  mutate.mockResolvedValueOnce({});
  const status = objective.modify({ status: "COMPLETED" });
  await objective.modify({ label: "Newer title" });
  rejectStatus(new Error("Test status save refused"));
  await expect(status).rejects.toThrow("Test status save refused");
  expect(objective.get()).toMatchObject({ status: "NOT_STARTED", label: "Newer title" });
});

it.each([
  { latestFirst: false, firstSucceeds: false, expected: "NOT_STARTED" },
  { latestFirst: true, firstSucceeds: false, expected: "NOT_STARTED" },
  { latestFirst: true, firstSucceeds: true, expected: "IN_PROGRESS" }
] as const)("restores the last saved status ($latestFirst, $firstSucceeds)", async ({
  latestFirst, firstSucceeds, expected
}) => {
  const objective = new ActiveObjectiveStore("objective:test-overlapping-status");
  objective.update((value) => ({ ...value, status: "NOT_STARTED" }));
  const complete: Array<(succeeds: boolean) => void> = [];
  mutate.mockImplementation(() => new Promise((resolve, reject) => {
    complete.push((succeeds) => succeeds ? resolve({}) : reject(new Error("Test status refused")));
  }));
  const first = objective.modify({ status: "IN_PROGRESS" }).catch(() => undefined);
  const latest = objective.modify({ status: "COMPLETED" }).catch(() => undefined);
  expect(objective.get().status).toBe("COMPLETED");
  if (latestFirst) {
    complete[1](false);
    await latest;
    expect(objective.get().status).toBe("IN_PROGRESS");
  }
  complete[0](firstSucceeds);
  await first;
  if (!latestFirst) {
    expect(objective.get().status).toBe("COMPLETED");
    complete[1](false);
    await latest;
  }
  expect(objective.get().status).toBe(expected);
});
