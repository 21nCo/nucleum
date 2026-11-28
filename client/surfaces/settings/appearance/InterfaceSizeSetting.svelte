<script lang="ts">
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import Slider from "@21n/ui/elements/slider/Slider.svelte";
  import FormControlLabelWrapper from "@21n/ui/elements/text/formLabel/FormControlLabelWrapper.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    INTERFACE_SIZE_MAX,
    INTERFACE_SIZE_MIN,
    INTERFACE_SIZE_STEP,
    resolveInterfaceSizeLabel
  } from "@nucleum/shared-state/preferences/interface-size";

  const value = $derived($userPreferences.accessibilitySizingFactor ?? 1);

  function onInput(event: Event) {
    userPreferences.setAccessibilitySizingFactor(
      Number((event.target as HTMLInputElement).value)
    );
  }
</script>

<div data-testid="interface-size-setting">
  <FormControlLabelWrapper
    props={{
      label: "Interface size",
      orientation: Orientation.Vertical,
      tooltip: {
        body: "Scales text and controls across the app."
      }
    }}
    size={Size.sm}
  >
    <div class="flex flex-col gap-1 w-full mt-2">
      <Slider
        {value}
        min={INTERFACE_SIZE_MIN}
        max={INTERFACE_SIZE_MAX}
        step={INTERFACE_SIZE_STEP}
        ariaLabel="Interface size"
        ariaValueText={resolveInterfaceSizeLabel(value)}
        {onInput}
      />
      <div class="flex justify-between text-b3 text-fgs3">
        <span>Smaller</span>
        <span class="text-fgs1" data-testid="interface-size-value"
          >{resolveInterfaceSizeLabel(value)}</span
        >
        <span>Larger</span>
      </div>
    </div>
  </FormControlLabelWrapper>
</div>
