<script lang="ts">
  import { onMount } from "svelte";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { subscription } from "@nucleum/surfaces/subscription/subscription";

  import { Size } from "@21n/ui/elements/size.enum";

  import type { IPlan } from "@nucleum/surfaces/subscription/plan-presentation.type";
  import type { IBillingAddress } from "@nucleum/schema/account/subscription";
  import { BillingCycle } from "@nucleum/schema/account/subscription";
  import PlanCard from "@nucleum/surfaces/subscription/elements/PlanCard.svelte";
  import FullScreenCloseButton from "@nucleum/shell/navigation/components/FullScreenCloseButton.svelte";
  import { Action } from "@nucleum/client/config/action.enum";
  import account from "@nucleum/client/runtime/account/account.store";
  import type { BillFnCatalog } from "@nucleum/client/runtime/account/billfn-plan";
  import {
    resolveOfferedPlans,
    resolveYearlyTerms,
    resolveYearlyTermsLabel
  } from "@nucleum/surfaces/subscription/userPlan.utils";
  import BillingAddressCapture from "@nucleum/surfaces/subscription/BillingAddressCapture.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import context from "@nucleum/client/runtime/context.store";
  import { OperatingSystem } from "@nucleum/client/runtime/context.type";
  import { postDataToParent } from "@nucleum/client/runtime/embed/embed.utils";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import { dispatchCustomEvent } from "@21n/shared-utils/dom-events";
  import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
  import { PaymentProvider } from "@nucleum/schema/account/payment-provider";
  import DropDown from "@21n/ui/elements/dropdown/DropDown.svelte";
  import { EmbedDataMessage } from "@nucleum/client/runtime/embed/embedMessage.enum";

  let selectedCycle: BillingCycle = BillingCycle.YEARLY;
  let isBillingAddressCapture = false;
  let selectedPlan: IPlan | null = null;
  let billingAddress: IBillingAddress = {
    name: "",
    email: "",
    street: "",
    city: "",
    state: "",
    country: "",
    zipcode: ""
  };
  let isRedirecting = false;
  let isSwitching = false;
  /** TIDY-566 enables this alongside the BillFn web purchase handlers. */
  const isBillFnWebPurchaseEnabled = false;
  let billFnCheckoutCatalog: BillFnCatalog | undefined;
  $: isAppleContext =
    $context.isEmbed &&
    ($context.os === OperatingSystem.IOS || $context.os === OperatingSystem.MACOS);
  $: offeredPlans = resolveOfferedPlans(
    $account.plan,
    isAppleContext,
    billFnCheckoutCatalog
  );
  $: isNewProOffered = offeredPlans.some((plan) => plan.firstYearDiscount);
  $: selectedTerms =
    selectedPlan && selectedCycle === BillingCycle.YEARLY
      ? resolveYearlyTerms(selectedPlan, $account.plan)
      : undefined;

  onMount(() => {
    if (isBillFnWebPurchaseEnabled && !isAppleContext) void loadCheckoutCatalog();
  });

  /** Keep the existing offer when the account's regional catalog is unavailable. */
  async function loadCheckoutCatalog() {
    try {
      const [{ resolveAccountRegion }, { createNucleumBillFnClient }] =
        await Promise.all([
          import("@nucleum/client/runtime/account/account-storage"),
          import("@nucleum/client/runtime/account/billfn-client")
        ]);
      const client = await createNucleumBillFnClient(await resolveAccountRegion());
      const result = await client.getCatalog();
      if (result.ok) billFnCheckoutCatalog = result.data;
    } catch {
      billFnCheckoutCatalog = undefined;
    }
  }

  /** The yearly badge holds for both plans of today's offer; with new Pro each card shows its own saving. */
  function resolveBillingPeriods(isSavingOnCards: boolean, isAppleContext: boolean) {
    const periods = [
      { value: BillingCycle.MONTHLY, label: "Billed monthly" },
      {
        value: BillingCycle.YEARLY,
        label: "Billed yearly",
        badge: isSavingOnCards ? undefined : "-20%"
      }
    ];
    if (!isAppleContext) {
      periods.push({ value: BillingCycle.LIFETIME, label: "Lifetime" });
    }
    return periods;
  }

  async function onSwitch(plan?: IPlan) {
    selectedPlan = plan || null;
    if (isAppleContext) {
      await completePurchaseOnIOS();
      return;
    }
    isBillingAddressCapture = true;
    isSwitching = true;
  }

  async function onSwitchProceed() {
    isRedirecting = true;
    const response = await subscription.modifySubscription({
      type: "switch",
      plan: selectedPlan?.type,
      cycle: selectedCycle,
      billing: billingAddress,
      product: $appStore.product
    });
    if (response?.nonce && response.paymentLink) {
      window.location.href = response.paymentLink;
    } else {
      isRedirecting = false;
      showPurchaseError(response);
    }
  }

  async function onCancel() {
    requireCommandHost().runAction(Action.USER_PLAN_CANCELATION);
  }

  async function onChoose(plan: IPlan) {
    selectedPlan = plan;
    if (isAppleContext) {
      await completePurchaseOnIOS();
      return;
    }
    isBillingAddressCapture = true;
  }

  async function completePurchaseOnIOS() {
    const productId = formProductId();
    const response = await subscription.initiateSubscription({
      plan: selectedPlan?.type,
      cycle: selectedCycle,
      product: $appStore.product,
      provider: PaymentProvider.APPLE
    });
    if (!response || !response.nonce) {
      showPurchaseError(response);
      return;
    }
    postDataToParent(EmbedDataMessage.PURCHASE, {
      productId,
      nonce: response.nonce
    });
    dispatchCustomEvent(GlobalEvent.APP_LOADING_STATUS, {
      message: `Purchasing the plan...`,
      subMessage: ""
    });
    function formProductId() {
      return `app.${$appStore.product}.${selectedPlan?.type}.${selectedCycle}`;
    }
  }

  /** The old payment routes sell only the old Nucleus products, so new Pro never reaches them. */
  async function onProceed() {
    if (!selectedPlan) {
      return;
    }
    if (selectedPlan.firstYearDiscount) {
      showPurchaseError(undefined);
      return;
    }
    if (isSwitching) {
      await onSwitchProceed();
      return;
    }
    isRedirecting = true;
    const response = await subscription.initiateSubscription({
      plan: selectedPlan?.type,
      cycle: selectedCycle,
      billing: billingAddress,
      product: $appStore.product
    });
    if (response?.nonce && response.paymentLink) {
      window.location.href = response.paymentLink;
    } else {
      isRedirecting = false;
      showPurchaseError(response);
    }
  }

  function showPurchaseError(response: { reason?: string } | undefined) {
    toasts.error(
      response?.reason === "offline"
        ? "Connect to the internet and try again"
        : "Unable to start payment. Please try again."
    );
  }
</script>

{#if isRedirecting}
  <EmptyStatusView
    isLoadingState={true}
    loadingText="Redirecting to payment..."
  />
{:else if isBillingAddressCapture}
  <div class="flex flex-col items-center h-full w-full overflow-auto">
    {#if selectedTerms}
      <p class="max-w-3xl w-full px-4 pt-6 text-b2 text-fgs1">
        {selectedPlan?.name} yearly: {resolveYearlyTermsLabel(selectedTerms)}
      </p>
    {/if}
    <BillingAddressCapture bind:billingAddress {onProceed} />
  </div>
{:else}
  <div
    class="flex flex-col gap-8 h-full w-full overflow-auto max-w-4xl mx-auto"
  >
    <div
      class="flex justify-between items-center w-full cw:mb-6 px-4 cw:mt-12 pt-6 dp:pt-8"
    >
      <div class="flex items-center flex-wrap gap-2">
        <div class="cw:text-h3 text-h1 text-fgs2">Choose your plan</div>
        {#if $account.plan?.discount && !isAppleContext && selectedCycle !== BillingCycle.MONTHLY}
          <div
            class="cw:text-b3 text-b2 px-2 py-1 rounded-md bg-bgs2 text-ags1 font-medium border border-brs3"
          >
            Early Member - {$account.plan?.discount?.first}% discount applied{isNewProOffered
              ? " to Sync"
              : ""}.
          </div>
        {/if}
      </div>
      <div>
        <DropDown
          items={resolveBillingPeriods(isNewProOffered, isAppleContext)}
          isDisableSearch={true}
          bind:value={selectedCycle}
          size={Size.sm}
          popoverWidth="w-40"
        />
      </div>
    </div>

    <div class="flex-1 px-4 pb-3 dp:pb-12 w-full">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mx-auto h-full">
        {#each offeredPlans.filter((plan) => plan.price[selectedCycle]) as plan (plan.type)}
          <PlanCard
            plans={offeredPlans}
            {plan}
            currentPlan={$account.plan}
            period={selectedCycle}
            isPreventDiscounting={isAppleContext}
            isShowYearlySaving={isNewProOffered}
            onSwitch={() => onSwitch(plan)}
            onChoose={() => onChoose(plan)}
            onCancel={() => onCancel()}
          />
        {/each}
      </div>
    </div>
  </div>
{/if}
<FullScreenCloseButton isFloat={true} path={Action.USER_PLAN} />
