<script lang="ts">
  let {
    value = $bindable(""),
    placeholder = "Time",
    onChange = undefined
  }: {
    value?: string;
    placeholder?: string;
    onChange?: ((event: CustomEvent<string>) => void) | undefined;
  } = $props();

  function handleChange() {
    const changeEvent = new CustomEvent<string>("change", {
      detail: value
    });
    onChange?.(changeEvent);
  }
</script>

<input
  type="time"
  bind:value
  onchange={handleChange}
  class="rounded-md outline-hidden p-2 bg-bgs2 focus:outline-solid focus:outline-2 focus:outline-offset-2 focus:outline-aps1 portrait:w-24 portrait:min-w-24 w-40 min-w-40"
  {placeholder}
/>

<style>
  input::-webkit-date-and-time-value {
    min-height: revert;
    text-align: revert;
  }

  input::-webkit-datetime-edit {
    display: revert;
    padding-block: revert;
  }

  input::-webkit-datetime-edit-fields-wrapper {
    padding: revert;
  }

  input::-webkit-datetime-edit-hour-field,
  input::-webkit-datetime-edit-minute-field,
  input::-webkit-datetime-edit-meridiem-field {
    padding-block: revert;
  }

  input::-webkit-calendar-picker-indicator {
    line-height: revert;
  }
</style>
