import "fake-indexeddb/auto";
import { render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Presets from "./Presets.svelte";
import PresetItem from "./PresetItem.svelte";
import { focusableElements } from "@21n/ui/actions/focus-trap.action";
import { setupFocusKeyboard } from "../../../../../tests/utils/focus-keyboard";
import { pointronPreferences } from "@nucleum/features/focus/preferences.store";
import {
  BreakCompositionType,
  SessionCompositionType,
  type SessionComposition
} from "@nucleum/features/focus/sessionComposition.type";

function fakePreset(id: string, name: string): SessionComposition {
  return {
    id,
    name,
    type: SessionCompositionType.TOTAL_DURATION,
    focusDuration: 0,
    breakDuration: 0,
    totalDuration: 1200,
    numberOfBreaks: 0,
    breakReminder: 600,
    breakType: BreakCompositionType.REMINDER
  };
}

const first = fakePreset("fake-preset-1", "Fake preset one");
const second = fakePreset("fake-preset-2", "Fake preset two");

const presetIds = () => pointronPreferences.get().presets.map((x) => x.id);

const presetName = (name: string) =>
  screen.getByText(name, { selector: "[role=button]" });

const presetButton = (name: string) =>
  presetName(name).closest("button") as HTMLButtonElement;

let originalPresets: SessionComposition[];

const user = setupFocusKeyboard();

beforeEach(() => {
  originalPresets = pointronPreferences.get().presets;
  const modify = pointronPreferences.modify;
  vi.spyOn(pointronPreferences, "modify").mockImplementation((changes) =>
    modify(changes, { isPersist: false })
  );
  pointronPreferences.modify({ presets: [first, second] });
});

afterEach(() => {
  pointronPreferences.modify({ presets: originalPresets });
  vi.restoreAllMocks();
});

describe.each([
  { place: "the preset picker", isSettingsContext: false },
  { place: "settings", isSettingsContext: true }
])("preset edit mode in $place", ({ isSettingsContext }) => {
  it("gives each preset and its Delete button their own tab stop", async () => {
    render(Presets, { props: { isInEditMode: true, isSettingsContext } });

    const [firstDelete, secondDelete] = screen.getAllByRole("button", {
      name: "Delete preset"
    });
    expect(firstDelete.parentElement?.closest("button")).toBeNull();

    const stops = [
      presetButton("Fake preset one"),
      presetName("Fake preset one"),
      firstDelete,
      presetButton("Fake preset two"),
      presetName("Fake preset two"),
      secondDelete
    ];
    expect(focusableElements(document.body)).toEqual(stops);
    for (const stop of stops) {
      await user.tab();
      expect(document.activeElement).toBe(stop);
    }
  });

  it.each(["{Enter}", " "])(
    "deletes only the focused preset with '%s'",
    async (key) => {
      const onEdit = vi.fn();
      render(Presets, {
        props: { isInEditMode: true, isSettingsContext, onEdit }
      });

      screen.getAllByRole("button", { name: "Delete preset" })[1].focus();
      await user.keyboard(key);

      expect(presetIds()).toEqual([first.id]);
      await waitFor(() =>
        expect(screen.queryAllByText("Fake preset two")).toHaveLength(0)
      );
      expect(presetButton("Fake preset one")).toBeTruthy();
      expect(onEdit).not.toHaveBeenCalled();
    }
  );

  it.each(["{Enter}", " "])(
    "opens the focused preset with '%s'",
    async (key) => {
      const onEdit = vi.fn();
      render(Presets, {
        props: { isInEditMode: true, isSettingsContext, onEdit }
      });

      presetButton("Fake preset two").focus();
      await user.keyboard(key);

      expect(onEdit).toHaveBeenCalledOnce();
      expect(onEdit.mock.calls[0][0].detail.id).toBe(second.id);
      expect(presetIds()).toEqual([first.id, second.id]);
    }
  );
});

it("offers no Delete button outside edit mode", () => {
  render(PresetItem, { props: { preset: first, isExpandedVariant: true } });

  expect(presetButton("Fake preset one")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete preset" })).toBeNull();
});
