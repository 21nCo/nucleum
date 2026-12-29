<script lang="ts">
  import {
    activeSession,
    focusItemsStore
  } from "@nucleum/features/focus/session.store";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import PresetItem from "@nucleum/features/focus/advanced/presets/PresetItem.svelte";
  import PresetObjectivesSelector from "@nucleum/features/focus/advanced/presets/PresetGoalsSelector.svelte";
  import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
  import { onDestroy, onMount } from "svelte";
  import type { IFocusItem } from "@nucleum/features/focus/session.type";
  import ModalFooter from "@nucleum/shell/modal/ModalFooter.svelte";
  import modalEvent from "@nucleum/shell/overlays/modal.store";
  import { PointronAction } from "@nucleum/client/config/focus-action.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import ModalContentPadded from "@21n/ui/elements/modal/ModalContentPadded.svelte";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { focusReadPendingError } from "@nucleum/features/focus/preferences.store";
  import { advancedCompositionDraft } from "@nucleum/features/focus/advanced/composition/advancedCompositionDraft.store";
  let selectedObjectives = $state<IObjectiveThumb[]>([]);
  let newPresetLabel = $state("");
  const currentComposition = $derived(
    $advancedCompositionDraft ?? $activeSession.composition
  );

  const account = datafn.currentNamespace();
  onDestroy(
    datafn.subscribeClient((client) => {
      if (client.currentNamespace() !== account)
        modalEvent.hide(PointronAction.SAVE_PRESET_MODAL);
    })
  );

  onMount(async () => {
    const currentFocusItems = $focusItemsStore.items;
    if (currentFocusItems?.length) {
      const focusItemIds = currentFocusItems.map((item) => item.id);
      const objectives = await datafn.objective.query({
        select: ["*", "children.*", "tasks.*"],
        filters: {
          id: { $in: focusItemIds }
        }
      });
      if (objectives.data) {
        selectedObjectives = objectives.data as IObjectiveThumb[];
      }
    }
  });

  async function savePreset() {
    const result = await activeSession.saveCurrentCompositionAsPreset({
      objectives: selectedObjectives.map((g) => g.id),
      name: newPresetLabel,
      composition: currentComposition
    });
    if (result?.ok === false && result.error === focusReadPendingError) return false;
    return result;
  }
</script>

<div class="flex flex-col gap-6 justify-between w-full h-full">
  <ModalContentPadded class="flex flex-col gap-6 flex-grow">
    <div class="flex justify-center">
      <PresetItem
        preset={{
          ...currentComposition,
          name: newPresetLabel,
          objectives: selectedObjectives.map((g) => g.id)
        }}
        isExpandedVariant={true}
      />
    </div>
    <TextInput
      bind:value={newPresetLabel}
      placeholder="Preset name or leave empty"
      label={{ label: "Preset name", orientation: Orientation.Vertical }}
    />
    <PresetObjectivesSelector bind:selectedObjectives />
  </ModalContentPadded>
  <ModalFooter
    action={PointronAction.SAVE_PRESET_MODAL}
    size={Size.sm}
    primaryAction={{
      label: "Save",
      callback: savePreset
    }}
    secondaryAction={{
      label: "Cancel"
    }}
  />
</div>
