<script lang="ts">
  import type { IBillingAddress } from "@nucleum/schema/account/subscription";

  const testAddress: IBillingAddress = {
    name: "Fake Name",
    email: "billing@example.test",
    street: "Test Street",
    city: "Test City",
    state: "Test State",
    country: "US",
    zipcode: "00000"
  };
  let { billingAddress = testAddress, onProceed }: {
    billingAddress?: IBillingAddress;
    onProceed?: (event: CustomEvent<IBillingAddress>) => void;
  } = $props();
</script>

<button
  onclick={() => onProceed?.(new CustomEvent("proceed", { detail: billingAddress }))}
  >Proceed to Payment</button
>
