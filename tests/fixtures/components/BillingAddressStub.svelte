<script lang="ts">
  let { billingAddress = $bindable({}), onProceed } = $props();
</script>

<button
  onclick={() => {
    billingAddress = { name: "Fake Name", country: "US" };
    onProceed?.();
  }}>Proceed to Payment</button
>
