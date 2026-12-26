import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
import GoalTitleRow from "@nucleum/features/focus/goals/info/GoalTitleRow.svelte";
import { startTitleRename } from "@nucleum/features/records/title-rename";

const ID = "objective:fake-objective" as unknown as IRecordId;

afterEach(cleanup);

/** Shows the objective name field, open, on a fake objective. */
function openField() {
  const state = writable({ id: ID, label: "Stored name", isInEditMode: true });
  const modify = vi.fn(async (_value: { label?: string }) => undefined);
  const objective = {
    ...state,
    id: ID,
    modify,
    toggleEditMode: (isInEditMode: boolean) =>
      state.update((current) => ({ ...current, isInEditMode }))
  } as unknown as IActiveObjectiveStore;
  const view = render(GoalTitleRow, { props: { objective } });
  const input = view.getByTestId("objective-name-input") as HTMLInputElement;
  return { state, modify, input };
}

it("returns to the open objective name field on Rename, keeping what was typed", async () => {
  const { modify, input } = openField();
  await waitFor(() => expect(document.activeElement).toBe(input));
  await fireEvent.input(input, { target: { value: "Half typed" } });
  input.blur();
  expect(document.activeElement).not.toBe(input);

  startTitleRename(ID);
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(input.value).toBe("Half typed");
  expect(modify).not.toHaveBeenCalled();
});

it("ignores the menu's Enter release and saves when Enter is pressed in the objective name", async () => {
  const { state, modify, input } = openField();
  await waitFor(() => expect(document.activeElement).toBe(input));
  await fireEvent.keyUp(input, { key: "Enter" });
  expect(get(state).isInEditMode).toBe(true);
  expect(modify).not.toHaveBeenCalled();

  await fireEvent.input(input, { target: { value: "New name" } });
  await fireEvent.keyDown(input, { key: "Enter" });
  await fireEvent.keyUp(input, { key: "Enter" });
  await waitFor(() => expect(get(state).isInEditMode).toBe(false));
  expect(modify).toHaveBeenCalledExactlyOnceWith({ label: "New name" });
});

it("keeps the objective name when Enter follows typing within a second", async () => {
  const { state, modify, input } = openField();
  await waitFor(() => expect(document.activeElement).toBe(input));
  modify.mockImplementation(async (value) =>
    state.update((current) => ({ ...current, ...value }) as typeof current)
  );
  vi.useFakeTimers();
  try {
    await fireEvent.input(input, { target: { value: "New name" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.keyUp(input, { key: "Enter" });
    await vi.advanceTimersByTimeAsync(2000);
  } finally {
    vi.useRealTimers();
  }
  expect(get(state)).toMatchObject({ label: "New name", isInEditMode: false });
  expect(modify.mock.lastCall?.[0]).toEqual({ label: "New name" });
});
