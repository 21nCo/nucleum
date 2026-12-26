import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
import GoalTitleRow from "@nucleum/features/focus/goals/info/GoalTitleRow.svelte";
import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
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

describe("Leaving the objective name field", () => {
  type Name = { label?: string };
  const OBJECTIVE = "objective:fake-left-objective" as unknown as IRecordId;

  async function openField() {
    const state = writable({ id: OBJECTIVE, label: "Stored name", isInEditMode: true });
    const persist = vi.fn(async (_value: Name): Promise<unknown> => undefined);
    const objective = {
      ...state,
      id: OBJECTIVE,
      modify: async (value: Name) => {
        const previous = get(state);
        state.update((current) => ({ ...current, ...value }));
        try {
          await persist(value);
        } catch (error) {
          state.set(previous);
          throw error;
        }
      },
      toggleEditMode: (isInEditMode: boolean) =>
        state.update((current) => ({ ...current, isInEditMode }))
    } as unknown as IActiveObjectiveStore;
    const view = render(GoalTitleRow, { props: { objective } });
    const input = () => view.getByTestId("objective-name-input") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input()));
    vi.useFakeTimers();
    return {
      state,
      persist,
      input,
      saved: () => persist.mock.calls.map(([value]) => value.label),
      type: (value: string) => fireEvent.input(input(), { target: { value } }),
      leave: async (how: string) => {
        if (how === "Enter") await fireEvent.keyDown(input(), { key: "Enter" });
        else
          void finishEditMode(OBJECTIVE.toString(), () =>
            objective.toggleEditMode(false)
          );
        await vi.advanceTimersByTimeAsync(0);
      }
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  const ways = ["Enter", "Close edit mode"];

  it.each(ways)("keeps the name when %s follows typing at once", async (how) => {
    const field = await openField();
    await field.type("New name");
    await field.leave(how);
    await vi.advanceTimersByTimeAsync(2000);
    expect(new Set(field.saved())).toEqual(new Set(["New name"]));
    expect(get(field.state)).toMatchObject({ label: "New name", isInEditMode: false });
  });

  it.each(ways)("keeps the latest name when %s follows typing during a save", async (how) => {
    const field = await openField();
    let finishSave = () => {};
    field.persist.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSave = () => resolve({});
      })
    );
    await field.type("First name");
    await vi.advanceTimersByTimeAsync(1000);
    expect(field.saved()).toEqual(["First name"]);
    await field.type("Second name");
    await field.leave(how);
    finishSave();
    await vi.advanceTimersByTimeAsync(2000);
    expect(field.saved().at(-1)).toBe("Second name");
    expect(get(field.state)).toMatchObject({ label: "Second name", isInEditMode: false });
  });
});
