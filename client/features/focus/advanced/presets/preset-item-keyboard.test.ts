import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Presets from "./Presets.svelte";
import PresetItem from "./PresetItem.svelte";
import PresetSettings from "./PresetSettings.svelte";
import PresetPicker from "../composition/PresetPicker.svelte";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { focusableElements } from "@21n/ui/actions/focus-trap.action";
import { PointronAction } from "@nucleum/client/config/focus-action.enum";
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

  it.each([
    { from: 0, key: "{Enter}", lands: "Fake preset two" },
    { from: 0, key: " ", lands: "Fake preset two" },
    { from: 1, key: "{Enter}", lands: "Fake preset one" },
    { from: 1, key: " ", lands: "Fake preset one" }
  ])(
    "moves focus to $lands after deleting preset $from with '$key'",
    async ({ from, key, lands }) => {
      render(Presets, { props: { isInEditMode: true, isSettingsContext } });

      screen.getAllByRole("button", { name: "Delete preset" })[from].focus();
      await user.keyboard(key);

      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: "Delete preset" })
        ).toHaveLength(1)
      );
      expect(document.activeElement).toBe(presetButton(lands));
    }
  );

  it("leaves focus alone when a pointer deletes a preset", async () => {
    render(Presets, { props: { isInEditMode: true, isSettingsContext } });
    const focus = vi.spyOn(presetButton("Fake preset two"), "focus");

    await fireEvent.click(
      screen.getAllByRole("button", { name: "Delete preset" })[0],
      { detail: 1 }
    );

    expect(presetIds()).toEqual([second.id]);
    expect(focus).not.toHaveBeenCalled();
  });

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

describe("deleting the last preset with the keyboard", () => {
  beforeEach(() => {
    pointronPreferences.modify({ presets: [first] });
  });

  it("moves focus to the control after the list", async () => {
    render(PresetPicker);
    await user.click(screen.getByRole("button", { name: "Edit" }));

    screen.getByRole("button", { name: "Delete preset" }).focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(screen.queryAllByText("Fake preset one")).toHaveLength(0)
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add new preset" })
    );
  });

  it("moves focus to the control after the list in settings", async () => {
    render(PresetSettings);

    screen.getByRole("button", { name: "Delete preset" }).focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(screen.queryAllByText("Fake preset one")).toHaveLength(0)
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add new preset" })
    );
  });
});

describe("Add new preset after the last preset is deleted", () => {
  beforeEach(() => {
    pointronPreferences.modify({ presets: [first] });
  });

  it.each([
    {
      place: "the preset picker",
      open: () => render(PresetPicker),
      key: "{Enter}"
    },
    { place: "the preset picker", open: () => render(PresetPicker), key: " " },
    { place: "settings", open: () => render(PresetSettings), key: "{Enter}" },
    { place: "settings", open: () => render(PresetSettings), key: " " }
  ])("opens the editor in $place with '$key'", async ({ open, key }) => {
    const runAction = vi.fn();
    configureCommandHost({
      resolveAction: () => null,
      runAction,
      runResourceAction: () => undefined
    });
    open();
    const edit = screen.queryByRole("button", { name: "Edit" });
    if (edit) await user.click(edit);

    screen.getByRole("button", { name: "Delete preset" }).focus();
    await user.keyboard(key);
    await waitFor(() =>
      expect(screen.queryAllByText("Fake preset one")).toHaveLength(0)
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add new preset" })
    );
    expect(runAction).not.toHaveBeenCalled();
    await user.keyboard(key);

    expect(runAction).toHaveBeenCalledExactlyOnceWith(
      PointronAction.EDIT_PRESET,
      { componentParams: { id: "" } }
    );
  });
});

it("offers no Delete button outside edit mode", () => {
  render(PresetItem, { props: { preset: first, isExpandedVariant: true } });

  expect(presetButton("Fake preset one")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete preset" })).toBeNull();
});
