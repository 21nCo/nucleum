import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
import GoalTitleRow from "@nucleum/features/focus/goals/info/GoalTitleRow.svelte";
import { startTitleRename } from "@nucleum/features/records/title-rename";

const ID = "objective:fake-objective" as unknown as IRecordId;

afterEach(cleanup);

it("returns to the open objective name field on Rename, keeping what was typed", async () => {
  const state = writable({ id: ID, label: "Stored name", isInEditMode: true });
  const modify = vi.fn(async () => undefined);
  const objective = {
    ...state,
    id: ID,
    modify,
    toggleEditMode: (isInEditMode: boolean) =>
      state.update((current) => ({ ...current, isInEditMode }))
  } as unknown as IActiveObjectiveStore;
  const view = render(GoalTitleRow, { props: { objective } });
  const input = view.getByTestId("objective-name-input") as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));
  await fireEvent.input(input, { target: { value: "Half typed" } });
  input.blur();
  expect(document.activeElement).not.toBe(input);

  startTitleRename(ID);
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(input.value).toBe("Half typed");
  expect(modify).not.toHaveBeenCalled();
});

it("keeps the saved objective name when Enter closes the field right after typing", async () => {
  const state = writable({ id: ID, label: "Stored name", isInEditMode: true });
  const modify = vi.fn(async (value: { label?: string }) =>
    state.update((current) => ({ ...current, label: value.label ?? "" }))
  );
  const objective = {
    ...state,
    id: ID,
    modify,
    toggleEditMode: (value: boolean) =>
      state.update((current) => ({ ...current, isInEditMode: value }))
  } as unknown as IActiveObjectiveStore;
  const view = render(GoalTitleRow, { props: { objective } });
  const input = view.getByTestId("objective-name-input") as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));
  vi.useFakeTimers();
  try {
    await fireEvent.input(input, { target: { value: "New name" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(modify.mock.calls).toEqual([[{ label: "New name" }]]);
  } finally {
    vi.useRealTimers();
  }
});
