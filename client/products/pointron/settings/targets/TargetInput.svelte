<script lang="ts">
  import { pointronPreferences } from "@nucleum/features/focus/preferences.store";
  import DurationInput from "@21n/ui/compositions/datetime/durationInput/DurationInput.svelte";
  import type { TimeScale } from "@21n/shared-utils/datetime/period.type";
  import { getCorrespoingHorizonFrequencyLabel } from "@21n/shared-utils/datetime/period";

  let { item }: { item: TimeScale } = $props();
  let value = $state(0);

  function onInput(event: CustomEvent<{ value: number }>) {
    const saving = pointronPreferences.modify(({ horizonTargets }) => ({
      horizonTargets: [
        ...(horizonTargets ?? []).filter((target) => target.scale !== item),
        { scale: item, target: event.detail.value }
      ]
    }));
    if (!saving) value = readTarget();
  }
  function readTarget() {
    return $pointronPreferences.horizonTargets?.find((target) => target.scale === item)?.target ?? 0;
  }
  $effect(() => { value = readTarget(); });
</script>

<DurationInput
  bind:value
  label={{ label: getCorrespoingHorizonFrequencyLabel(item) + " focus target" }}
  onChange={onInput}
/>
